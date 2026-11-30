#include <cstdlib>
#include <iostream>
#include <limits>
#include <string>

#include "mbot_bridge_client.hpp"

namespace {
void usage(const char* executable) { std::cerr << "Usage: " << executable << " --host HOST [--port 5005] (--goal-x X --goal-y Y | --stop)\n"; }
bool number(const char* text, double& value) { try { size_t consumed{}; value = std::stod(text, &consumed); return text[consumed] == '\0' && std::isfinite(value); } catch (...) { return false; } }
}

int main(int argc, char* argv[]) {
    std::string host; unsigned long port = 5005; double goal_x{}, goal_y{}; bool has_x = false, has_y = false, stop = false;
    for (int i = 1; i < argc; ++i) {
        const std::string option = argv[i];
        if (option == "--host" && i + 1 < argc) host = argv[++i];
        else if (option == "--port" && i + 1 < argc) { try { size_t consumed{}; port = std::stoul(argv[++i], &consumed); if (argv[i][consumed] != '\0' || port == 0 || port > 65535) throw std::runtime_error("bad"); } catch (...) { std::cerr << "Invalid --port.\n"; return 2; } }
        else if (option == "--goal-x" && i + 1 < argc) has_x = number(argv[++i], goal_x);
        else if (option == "--goal-y" && i + 1 < argc) has_y = number(argv[++i], goal_y);
        else if (option == "--stop") stop = true;
        else { usage(argv[0]); return 2; }
    }
    if (host.empty() || (stop ? (has_x || has_y) : !(has_x && has_y))) { usage(argv[0]); return 2; }
    try {
        mbot_bridge::Client bridge(host, static_cast<uint16_t>(port));
        if (stop) { bridge.stop(); std::cout << "Zero velocity command sent. Path cancellation is bridge/controller dependent.\n"; return 0; }
        const auto map = bridge.get_map(); const auto pose = bridge.get_pose(); const auto path = mbot_bridge::plan_to_goal(map, pose, goal_x, goal_y); bridge.send_path(path);
        std::cout << "Published " << path.size() << " SLAM-frame waypoints to CONTROLLER_PATH.\n";
    } catch (const std::exception& error) { std::cerr << "MBot navigation failed: " << error.what() << "\n"; return 1; }
    return 0;
}
