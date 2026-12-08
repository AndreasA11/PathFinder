#ifndef MBOT_BRIDGE_CLIENT_HPP
#define MBOT_BRIDGE_CLIENT_HPP

// A small, dependency-free client for the MBot Bridge WebSocket protocol.
// It deliberately talks only to the bridge; it does not link against LCM/ROS.

#include <array>
#include <cerrno>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <fstream>
#include <limits>
#include <queue>
#include <netdb.h>
#include <random>
#include <stdexcept>
#include <string>
#include <sys/socket.h>
#include <sys/types.h>
#include <unistd.h>
#include <vector>

#include "middleware/json.hpp"
#include "path_planner.hpp"

namespace mbot_bridge {

struct Pose2D { double x{}, y{}, theta{}; };
struct Map {
    double origin_x{}, origin_y{}, meters_per_cell{};
    size_t width{}, height{};
    std::vector<int8_t> cells;
};

// Read the text occupancy-grid format produced by the MBot mapping tools:
// origin_x origin_y width height meters_per_cell, followed by signed cells.
inline Map load_map_file(const std::string& filename) {
    std::ifstream input(filename);
    if (!input) throw std::runtime_error("Cannot open map file: " + filename);
    Map map;
    long long width = 0, height = 0;
    if (!(input >> map.origin_x >> map.origin_y >> width >> height >> map.meters_per_cell) ||
        !std::isfinite(map.origin_x) || !std::isfinite(map.origin_y) || !(map.meters_per_cell > 0) ||
        width <= 0 || height <= 0 || static_cast<unsigned long long>(width) > std::numeric_limits<size_t>::max() ||
        static_cast<unsigned long long>(height) > std::numeric_limits<size_t>::max())
        throw std::runtime_error("Invalid map header in " + filename);
    map.width = static_cast<size_t>(width); map.height = static_cast<size_t>(height);
    if (map.height > std::numeric_limits<size_t>::max() / map.width) throw std::runtime_error("Map is too large");
    map.cells.reserve(map.width * map.height);
    long long value = 0;
    for (size_t i = 0; i < map.width * map.height; ++i) {
        if (!(input >> value) || value < -128 || value > 127) throw std::runtime_error("Invalid or truncated map cells in " + filename);
        map.cells.push_back(static_cast<int8_t>(value));
    }
    return map;
}

inline std::string base64_encode(const std::vector<uint8_t>& input) {
    static constexpr char alphabet[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string out;
    for (size_t i = 0; i < input.size(); i += 3) {
        const uint32_t n = static_cast<uint32_t>(input[i]) << 16 |
            (i + 1 < input.size() ? static_cast<uint32_t>(input[i + 1]) << 8 : 0) |
            (i + 2 < input.size() ? input[i + 2] : 0);
        out += alphabet[(n >> 18) & 63]; out += alphabet[(n >> 12) & 63];
        out += i + 1 < input.size() ? alphabet[(n >> 6) & 63] : '=';
        out += i + 2 < input.size() ? alphabet[n & 63] : '=';
    }
    return out;
}

inline bool base64_decode(const std::string& text, std::vector<uint8_t>& out) {
    std::array<int, 256> table{}; table.fill(-1);
    const std::string alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    for (size_t i = 0; i < alphabet.size(); ++i) table[static_cast<unsigned char>(alphabet[i])] = static_cast<int>(i);
    if (text.empty() || text.size() % 4 != 0) return false;
    out.clear(); out.reserve(text.size() / 4 * 3);
    for (size_t i = 0; i < text.size(); i += 4) {
        int a = table[static_cast<unsigned char>(text[i])], b = table[static_cast<unsigned char>(text[i + 1])];
        int c = text[i + 2] == '=' ? -2 : table[static_cast<unsigned char>(text[i + 2])];
        int d = text[i + 3] == '=' ? -2 : table[static_cast<unsigned char>(text[i + 3])];
        if (a < 0 || b < 0 || c == -1 || d == -1 || (c == -2 && d != -2) || ((c == -2 || d == -2) && i + 4 != text.size())) return false;
        const uint32_t n = static_cast<uint32_t>(a) << 18 | static_cast<uint32_t>(b) << 12 |
            (c < 0 ? 0U : static_cast<uint32_t>(c) << 6) | (d < 0 ? 0U : static_cast<uint32_t>(d));
        out.push_back((n >> 16) & 0xff); if (c != -2) out.push_back((n >> 8) & 0xff); if (d != -2) out.push_back(n & 0xff);
    }
    return true;
}

class WebSocket {
public:
    WebSocket() = default;
    WebSocket(const WebSocket&) = delete;
    WebSocket& operator=(const WebSocket&) = delete;
    ~WebSocket() { close(); }

    void connect(const std::string& host, uint16_t port, int timeout_seconds = 5) {
        close();
        addrinfo hints{}; hints.ai_family = AF_UNSPEC; hints.ai_socktype = SOCK_STREAM;
        addrinfo* result = nullptr;
        const std::string port_text = std::to_string(port);
        if (::getaddrinfo(host.c_str(), port_text.c_str(), &hints, &result) != 0) throw std::runtime_error("Cannot resolve MBot Bridge host: " + host);
        for (addrinfo* ai = result; ai; ai = ai->ai_next) {
            fd_ = ::socket(ai->ai_family, ai->ai_socktype, ai->ai_protocol);
            if (fd_ < 0) continue;
            timeval tv{timeout_seconds, 0};
            ::setsockopt(fd_, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
            ::setsockopt(fd_, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof(tv));
            if (::connect(fd_, ai->ai_addr, ai->ai_addrlen) == 0) break;
            ::close(fd_); fd_ = -1;
        }
        ::freeaddrinfo(result);
        if (fd_ < 0) throw std::runtime_error("Cannot connect to MBot Bridge at " + host + ":" + port_text);
        std::random_device random; std::vector<uint8_t> nonce(16); for (auto& byte : nonce) byte = static_cast<uint8_t>(random());
        const std::string request = "GET / HTTP/1.1\r\nHost: " + host + ":" + port_text + "\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: " + base64_encode(nonce) + "\r\nSec-WebSocket-Version: 13\r\n\r\n";
        write_all(request.data(), request.size());
        std::string reply; char byte;
        while (reply.find("\r\n\r\n") == std::string::npos) { read_all(&byte, 1); reply += byte; if (reply.size() > 16384) throw std::runtime_error("MBot Bridge returned an oversized WebSocket handshake"); }
        if (reply.rfind("HTTP/1.1 101", 0) != 0 && reply.rfind("HTTP/1.0 101", 0) != 0) throw std::runtime_error("MBot Bridge did not accept the WebSocket upgrade");
    }

    void send_text(const std::string& text) { send_frame(0x1, text); }

    std::string receive_text() {
        for (;;) {
            uint8_t header[2]; read_all(header, 2); const uint8_t opcode = header[0] & 0x0f;
            uint64_t length = header[1] & 0x7f;
            if (length == 126) { uint8_t extended[2]; read_all(extended, 2); length = static_cast<uint64_t>(extended[0]) << 8 | extended[1]; }
            else if (length == 127) { uint8_t extended[8]; read_all(extended, 8); length = 0; for (uint8_t value : extended) { if (length > (std::numeric_limits<uint64_t>::max() >> 8)) throw std::runtime_error("Invalid WebSocket length"); length = (length << 8) | value; } }
            if (length > 64U * 1024U * 1024U) throw std::runtime_error("MBot Bridge frame is too large");
            uint8_t mask[4]{}; if (header[1] & 0x80) read_all(mask, 4);
            std::string data(static_cast<size_t>(length), '\0'); if (length) read_all(data.data(), data.size());
            if (header[1] & 0x80) for (size_t i = 0; i < data.size(); ++i) data[i] ^= static_cast<char>(mask[i % 4]);
            if (opcode == 0x8) throw std::runtime_error("MBot Bridge closed the WebSocket");
            if (opcode == 0x9) { send_frame(0xA, data); continue; }
            if (opcode != 0x1) throw std::runtime_error("Unsupported fragmented or binary WebSocket frame");
            return data;
        }
    }

    void close() noexcept { if (fd_ >= 0) { ::shutdown(fd_, SHUT_RDWR); ::close(fd_); fd_ = -1; } }

private:
    int fd_{-1};
    void read_all(void* buffer, size_t count) { char* cursor = static_cast<char*>(buffer); while (count) { const ssize_t n = ::recv(fd_, cursor, count, 0); if (n <= 0) throw std::runtime_error("MBot Bridge connection closed or timed out"); cursor += n; count -= static_cast<size_t>(n); } }
    void write_all(const void* buffer, size_t count) { const char* cursor = static_cast<const char*>(buffer); while (count) { const ssize_t n = ::send(fd_, cursor, count, 0); if (n <= 0) throw std::runtime_error("Unable to write to MBot Bridge"); cursor += n; count -= static_cast<size_t>(n); } }
    void send_frame(uint8_t opcode, const std::string& data) {
        std::vector<uint8_t> frame{static_cast<uint8_t>(0x80 | opcode)}; const uint64_t length = data.size();
        if (length < 126) frame.push_back(static_cast<uint8_t>(0x80 | length));
        else if (length <= 0xffff) { frame.push_back(0x80 | 126); frame.push_back(length >> 8); frame.push_back(length); }
        else { frame.push_back(0x80 | 127); for (int shift = 56; shift >= 0; shift -= 8) frame.push_back(length >> shift); }
        std::random_device random; uint8_t mask[4]; for (auto& byte : mask) byte = static_cast<uint8_t>(random()); frame.insert(frame.end(), mask, mask + 4);
        for (size_t i = 0; i < data.size(); ++i) frame.push_back(static_cast<uint8_t>(data[i]) ^ mask[i % 4]);
        write_all(frame.data(), frame.size());
    }
};

class Client {
public:
    Client(std::string host, uint16_t port = 5005) : host_(std::move(host)), port_(port) {}

    Pose2D get_pose() { const auto response = request("SLAM_POSE", "pose2D_t"); try { const auto& data = response["data"]; return {data["x"].as_number(), data["y"].as_number(), data["theta"].as_number()}; } catch (...) { throw std::runtime_error("MBot Bridge returned an invalid SLAM_POSE payload"); } }

    Map get_map() {
        const auto response = request("SLAM_MAP", "occupancy_grid_t");
        try {
            const auto& data = response["data"]; Map map;
            map.origin_x = data["origin_x"].as_number(); map.origin_y = data["origin_y"].as_number(); map.meters_per_cell = data["meters_per_cell"].as_number();
            const double width = data["width"].as_number(), height = data["height"].as_number(), count = data["num_cells"].as_number();
            if (!(map.meters_per_cell > 0) || width <= 0 || height <= 0 || std::floor(width) != width || std::floor(height) != height || !std::isfinite(map.origin_x) || !std::isfinite(map.origin_y) || width > static_cast<double>(std::numeric_limits<size_t>::max()) || height > static_cast<double>(std::numeric_limits<size_t>::max())) throw std::runtime_error("invalid map dimensions");
            map.width = static_cast<size_t>(width); map.height = static_cast<size_t>(height); if (map.height > std::numeric_limits<size_t>::max() / map.width || count != static_cast<double>(map.width * map.height)) throw std::runtime_error("invalid map cell count");
            std::vector<uint8_t> bytes; if (!base64_decode(data["cells"].as_string(), bytes) || bytes.size() != map.width * map.height) throw std::runtime_error("invalid map cells");
            map.cells.reserve(bytes.size()); for (uint8_t cell : bytes) map.cells.push_back(static_cast<int8_t>(cell)); return map;
        } catch (const std::runtime_error&) { throw; } catch (...) { throw std::runtime_error("MBot Bridge returned an invalid SLAM_MAP payload"); }
    }

    void send_path(const std::vector<Pose2D>& path) {
        middleware::JsonValue message = middleware::JsonValue::make_object(); message["type"] = "publish"; message["channel"] = "CONTROLLER_PATH"; message["dtype"] = "path2D_t";
        middleware::JsonValue data = middleware::JsonValue::make_object(), waypoints = middleware::JsonValue::make_array(); data["path_length"] = path.size();
        for (const auto& waypoint : path) { middleware::JsonValue item = middleware::JsonValue::make_object(); item["x"] = waypoint.x; item["y"] = waypoint.y; item["theta"] = waypoint.theta; waypoints.push_back(item); }
        data["path"] = waypoints; message["data"] = data; publish(message);
    }
    void stop() { middleware::JsonValue message = middleware::JsonValue::make_object(), data = middleware::JsonValue::make_object(); message["type"] = "publish"; message["channel"] = "MBOT_VEL_CMD"; message["dtype"] = "twist2D_t"; data["vx"] = 0; data["vy"] = 0; data["wz"] = 0; message["data"] = data; publish(message); }

private:
    std::string host_; uint16_t port_;
    middleware::JsonValue request(const std::string& channel, const std::string& dtype) {
        middleware::JsonValue message = middleware::JsonValue::make_object(); message["type"] = "request"; message["channel"] = channel; message["dtype"] = dtype; message["as_bytes"] = false;
        WebSocket socket; socket.connect(host_, port_); socket.send_text(message.dump()); const auto reply = middleware::JsonValue::parse(socket.receive_text());
        if (!reply.is_object() || !reply.contains("type")) throw std::runtime_error("MBot Bridge returned a malformed response");
        if (reply["type"].as_string() == "error") throw std::runtime_error(reply.contains("data") && reply["data"].is_string() ? "MBot Bridge: " + reply["data"].as_string() : "MBot Bridge rejected the request");
        if (reply["type"].as_string() != "response" || !reply.contains("data")) throw std::runtime_error("MBot Bridge returned an unexpected response"); return reply;
    }
    void publish(const middleware::JsonValue& message) { WebSocket socket; socket.connect(host_, port_); socket.send_text(message.dump()); }
};

inline path_planner::Map planner_map(const Map& map) {
    path_planner::Map result{map.meters_per_cell, map.origin_x, map.origin_y, map.width, map.height, {}}; result.data.reserve(map.cells.size());
    // MBot convention: only negative cells are known free. Unknown (0) remains blocked for safety.
    for (int8_t cell : map.cells) result.data.push_back(cell < 0 ? 0 : 100);
    return result;
}

inline std::vector<Pose2D> plan_to_goal(const Map& map, const Pose2D& start, double goal_x, double goal_y) {
    const auto planning_map = planner_map(map); path_planner::Cell first{}, last{};
    if (!path_planner::world_cell(planning_map, start.x, start.y, first) || !path_planner::world_cell(planning_map, goal_x, goal_y, last)) throw std::runtime_error("Start or goal is outside the SLAM map");
    const auto cells = path_planner::astar(planning_map, first, last); if (cells.empty()) throw std::runtime_error("No collision-free path to goal");
    std::vector<Pose2D> path; path.reserve(cells.size());
    for (size_t i = 0; i < cells.size(); ++i) { double theta = i + 1 < cells.size() ? std::atan2(static_cast<double>(cells[i + 1].y) - cells[i].y, static_cast<double>(cells[i + 1].x) - cells[i].x) : (path.empty() ? start.theta : path.back().theta); path.push_back({map.origin_x + cells[i].x * map.meters_per_cell, map.origin_y + cells[i].y * map.meters_per_cell, theta}); }
    return path;
}

// Return the closest explored free cell that touches unmapped space.  This is
// the useful definition of a maze exit for a saved SLAM map: the robot stays
// in known-free space and stops at the opening instead of driving into unknown.
inline Pose2D nearest_map_exit(const Map& map, const Pose2D& start) {
    const auto planning_map = planner_map(map); path_planner::Cell first{};
    if (!path_planner::world_cell(planning_map, start.x, start.y, first) || !path_planner::free_cell(planning_map, first))
        throw std::runtime_error("Robot pose is outside known free space in the selected map");
    const size_t count = map.width * map.height;
    std::vector<bool> visited(count, false); std::queue<path_planner::Cell> frontier;
    frontier.push(first); visited[first.y * map.width + first.x] = true;
    const int dx[] = {1, -1, 0, 0}; const int dy[] = {0, 0, 1, -1};
    while (!frontier.empty()) {
        const auto cell = frontier.front(); frontier.pop();
        bool touches_unknown = false;
        for (int direction = 0; direction < 4; ++direction) {
            const long long nx = static_cast<long long>(cell.x) + dx[direction];
            const long long ny = static_cast<long long>(cell.y) + dy[direction];
            if (nx < 0 || ny < 0 || nx >= static_cast<long long>(map.width) || ny >= static_cast<long long>(map.height)) continue;
            const size_t id = static_cast<size_t>(ny) * map.width + static_cast<size_t>(nx);
            if (map.cells[id] == 0) touches_unknown = true;
            if (!visited[id] && map.cells[id] < 0) {
                visited[id] = true;
                frontier.push({static_cast<size_t>(nx), static_cast<size_t>(ny)});
            }
        }
        if (touches_unknown) return {map.origin_x + (static_cast<double>(cell.x) + .5) * map.meters_per_cell,
                                    map.origin_y + (static_cast<double>(cell.y) + .5) * map.meters_per_cell, start.theta};
    }
    throw std::runtime_error("No reachable mapped exit was found");
}

}  // namespace mbot_bridge
#endif
