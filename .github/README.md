# Server3D — 3D Server Room Operations Console

**English** · [简体中文](../README.md)

Lay out server rooms, position racks, manage rack units, and monitor equipment in one interactive 3D console. Select rack-mounted equipment, power units, cooling units, or temperature and humidity loggers to see their readings, trends, and alerts.

## Screenshots

### Room overview

![3D overview of a server room with multiple racks, environmental equipment, and active alerts](../docs/screenshots/room.png)

### Temperature view

![Temperature readings shown around measurement points in the 3D room](../docs/screenshots/thermal.png)

### Rack and equipment details

![An open rack with a device extended on its rails and its details displayed alongside](../docs/screenshots/rack.png)

## Features

- **Configure rooms and racks.** Set room dimensions and rack position, orientation, and capacity from 1 to 60U. Rotate, zoom, switch to a top-down view, or open a single rack. The console checks room boundaries and overlapping rack footprints when you save.
- **Install and move equipment.** Mount servers, network switches, storage, power equipment, or patch panels in free rack units. Select an installed device to extend it on its rails and inspect it. Changing its height, moving it between racks, or removing it updates slot occupancy.
- **Monitor room equipment.** Place temperature and humidity loggers, precision cooling units, and power equipment. Switch between the room, temperature, and alert views to see placement, readings, and abnormal conditions.
- **Track readings and alerts.** Review device metrics, room temperature and humidity, historical trends, and alerts. Configure thresholds and acknowledge alerts. Incoming readings determine when an alert clears. Each asset can use demo data, receive data from an external collector, or have monitoring turned off.
- **Keep workspace data across restarts.** Room layouts, equipment settings, monitoring history, and alerts are stored in a workspace file.

Search the sidebar by room, rack, or device name, IP address, or device serial number. Select a result to locate it in the scene. Use **Back to room** or press Esc to return from a rack to the overview. The temperature view colors the area around each measurement point using its latest reading.

The room center is the layout origin. X is the horizontal axis and Z is the depth axis. Racks default to 42U, with U1 at the bottom. A 4U device starting at U10 occupies U10 through U13.

## Run locally

You need Node.js 22 or later and a browser that supports WebGL 2.

```sh
npm ci
npm start
```

Open [http://127.0.0.1:8080/](http://127.0.0.1:8080/). On the first run, Server3D creates two sample rooms with 11 racks, 29 rack-mounted devices, and 9 pieces of room equipment. Demo monitoring data includes normal readings, warnings, critical alerts, offline periods, and recoveries.

The same Node.js process serves the console and its Three.js files. Once dependencies are installed, the application runs without a CDN. If the browser cannot initialize WebGL, the room list, configuration controls, and monitoring panels are still available.

## Deployment

Run `npm ci --omit=dev` in the project directory. For a fresh deployment, choose a persistent workspace file path and set `SEED_DEMO=0` to start with an empty workspace.

### Windows PowerShell

```powershell
$env:SEED_DEMO = '0'
$env:DATA_FILE = 'D:\Server3D\data\workspace.json'
npm start
```

### Linux and macOS

```sh
SEED_DEMO=0 DATA_FILE="$PWD/data/site-workspace.json" npm start
```

For continuous operation, run the startup command through a system service or Task Scheduler. Give the service account read access to the application directory and write access to the workspace directory. Use one server process per `DATA_FILE`. Stop the service before copying the workspace file for a backup or upgrade. To restore it, place the saved file at the same path and restart the service.

The server listens on `127.0.0.1` by default. For team access, put it behind an HTTPS reverse proxy at the root of a dedicated domain. Configure authentication and access controls on the proxy, preserve the browser's original `Host` header, and forward requests to `127.0.0.1:8080`. Keep `DATA_FILE` in a persistent location so application updates and data backups can be managed independently.

### Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Address the server listens on |
| `PORT` | `8080` | Port the server listens on |
| `DATA_FILE` | `data/workspace.json` | Workspace file path |
| `SEED_DEMO` | `1` | Populate a new workspace with demo data. Set to `0` for an empty workspace. |
| `TELEMETRY_TOKEN` | Unset | Token for external telemetry collectors |
| `MONITOR_INTERVAL_MS` | `10000` | Demo sampling and online status check interval in milliseconds |
| `TELEMETRY_STALE_MS` | `60000` | Time in milliseconds before external readings become stale |

## Tests and license

Run `npm test` to check layout constraints, concurrent device installation, persistence, room equipment data migration, and alert escalation and recovery.

See [LICENSE](../LICENSE) for license terms.
