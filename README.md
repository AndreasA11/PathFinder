# Project 1: MBot Omni navigation

The project includes a dependency-free MBot Bridge client.  It reads the robot's
`SLAM_MAP` and `SLAM_POSE`, plans locally with the existing four-connected A*
planner, then publishes a `path2D_t` to `CONTROLLER_PATH`.  It communicates only
with the MBot Bridge WebSocket (`ws://HOST:PORT`); it does not require ROS or LCM.

## Build and navigate

Build the client:

```bash
make mbot_navigation
```

With SLAM and the MBot Bridge already running on the robot, command a goal in
SLAM-map meters:

```bash
./build/mbot_navigation --host mbot.local --port 5005 --goal-x 1.0 --goal-y -0.5
```

The bridge defaults to port `5005`.  Connection and read timeouts are five
seconds.  Any bridge error, invalid map, unknown/occupied start or goal, or
unreachable goal aborts before a path is published.  MBot map cells follow the
provided convention: negative is known free; zero (unknown) and positive
(occupied) are treated as blocked conservatively.

To request zero velocity:

```bash
./build/mbot_navigation --host mbot.local --port 5005 --stop
```

Whether zero velocity cancels an already-following path depends on the robot
controller, so verify the robot has stopped.  Test in clear space at low risk and
watch the robot's pose after publishing a path.

## Escape the saved real maze

`maps/current.map` is an MBot text occupancy grid.  It uses the same SLAM frame
as the bridge: negative cells are known free, zero is unknown, and positive is
occupied.  The client can use the robot's live `SLAM_POSE` as the start and find
the closest reachable known-free cell bordering unknown space (a mapped maze
opening):

```bash
make mbot_navigation
./build/mbot_navigation --host mbot.local --port 5005 \
  --map maps/current.map --escape
```

For a specific exit selected from the GUI (or measured from the map), replace
`--escape` with `--goal-x X --goal-y Y`.  The saved map and current SLAM pose
must use the same origin and resolution; the program rejects a pose or goal that
is not in known free space.  Keep clear of the robot while testing and use **Send
zero velocity** if needed.

## Web frontend

Start the regular gateway and frontend in separate terminals:

```bash
make build mbot_navigation
./build/project1
make gui
```

Open `http://127.0.0.1:8080`.  In **MBot Omni Bridge**, enter the robot's IP
address or domain name, its bridge port, and a SLAM-frame goal.  “Navigate robot”
performs the complete fetch-plan-publish flow; “Send zero velocity” sends
`MBOT_VEL_CMD`.  The browser passes these values to the local frontend helper,
which invokes the compiled client rather than exposing the robot connection to
browser JavaScript.

The **Real Maze Escape** panel loads `maps/current.map`.  Light pixels are known
free, dark pixels are occupied, and gray pixels are unknown.  Click a light
pixel to choose an exit, then click **Send selected maze exit**.  Or click
**Nearest mapped exit** to have the client choose the closest reachable mapped
opening from the robot's live pose.  Both actions plan against `current.map` and
send the resulting path to `CONTROLLER_PATH`.

## FK Docker launcher

`launch_mbot_docker.bash` wraps the course FK Docker launcher, first building and
then running the MBot client in that same container environment:

```bash
FK_LAUNCH=/path/to/launch_fk_docker.bash ./launch_mbot_docker.bash \
  --host mbot.local --port 5005 --goal-x 1.0 --goal-y -0.5
```

The course FK launcher was not included in this repository, so set `FK_LAUNCH`
when it is not available as `./launch_fk_docker.bash`.  Its container must be able
to reach the robot's network address and port.

## Robot model

[`bridges/mbot_omni.urdf`](bridges/mbot_omni.urdf) is a single-link MBot Omni
model.  Its visual geometry references the provided `bridges/omni.glb` asset
relative to the URDF.  The collision cylinder is intentionally conservative for
visualization and simple collision tools.
