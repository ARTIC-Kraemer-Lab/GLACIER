(faq)=

# FAQ / Troubleshooting

## General

### Where are my workflows and data stored?

- **Config directory**: catalogues, cloned workflow repositories, and the instances database.
- **Data directory**: instance run directories (parameters, logs, work directories, reports).

Data defaults to `~/GLACIER`; config defaults to Electron's `userData` directory in the packaged app or `~/GLACIER/Library` in web mode. You can view and change these paths in **Settings → General → Storage locations**.

Avoid cloud-synced folders such as OneDrive, iCloud Drive, Dropbox, or Google Drive, and macOS-protected folders such as Documents, Desktop, or Downloads. Docker and Nextflow may not be able to access run data stored there.

### Can I use GLACIER without Docker?

No — Docker is required to run Nextflow pipelines. GLACIER checks for Docker on startup and shows a warning in the Library page if it is not found.

- **macOS / Linux**: Install [Docker Desktop](https://www.docker.com/products/docker-desktop/) and ensure the daemon is running.
- **Windows**: Docker is bundled inside the WSL image. Follow the guided setup in **Settings → Environment** to configure WSL 2 or later.

### Can I use GLACIER for workflows that are not from the ARTIC Network?

Yes. You can add any GitHub repository that contains a valid Nextflow workflow (with a `nextflow_schema.json` file). Use **Actions → Add Repository** to add your own workflows.

## Catalogue issues

### I typed `artic-network` but nothing happened

The shorthand name works only if the organisation has a repository called `glacier-catalogue`. Try adding the catalogue using the full `owner/repo` form: `artic-network/glacier-catalogue`.

Adding a catalogue from GitHub requires internet access. If you are behind a corporate proxy, you may need to configure Git proxy settings.

If you do not have internet access, you can use {ref}`shards <shards>` — portable bundles that contain workflows, containers, and data — to load catalogues and workflows offline.

### Some workflows have broken URLs in the catalogue

The ARTIC Network catalogue intentionally includes some entries with invalid repository URLs (e.g. `artic-network/raccoon_nf` — note the underscore). These are used for testing error handling. Workflows with valid URLs will install normally.

## Workflow issues

### My workflow is stuck at "created"

The instance was created but never launched. Open the **Instances** page, click the status icon to open the Parameters page, and click **Launch**.

### My workflow failed — where do I look for errors?

1. **Monitor → Logs** tab — check `stderr` and `nextflow.log` for error messages.
2. **Monitor → Progress** tab — look for process nodes with red error icons.
3. Click the **⋮** menu on a failed process and inspect `.command.err` and `.command.out` for task-level errors.

### How do I collect logs to send to developers?

Open the failed run and choose **Actions → Collect logs**, or use **Collect logs** on the instance in the **Instances** page. GLACIER writes a single `.txt` report containing:

- the operating system, CPU and memory, GLACIER and Nextflow versions
- Docker client/server information (and WSL details on Windows)
- the launch parameters, profile and Nextflow config
- `stdout.log`, `stderr.log`, `nextflow.log` and rotated logs
- the in-app message log and backend console output for the current session
- output logs and the Nextflow trace
- the command, error and log files for every failed work-directory task

You can also collect a general report from **Settings → Troubleshooting**; it automatically includes the most recently active instance.

> The report contains local file paths, parameter values and possibly sample identifiers. Review it before sharing it with anyone.

### How do I update an installed workflow?

On the workflow card in the Library, click the **⋮** menu and select **Check for updates**. If a newer commit is available on the default branch, GLACIER will pull the latest changes.

## Performance

### Why is the progress tree not updating?

The Progress tab refreshes every 5 seconds. If your workflow is very short, it may complete before the first refresh. Check the Logs tab for the final output.

### The Monitor page feels slow

The Logs tab refreshes every 1 second. For workflows with high-output processes, this can be demanding. Switch to the Progress or Reports tab if you do not need live log streaming.

## Environment

### Windows: WSL 2 or later setup fails

Open **Settings → Environment** and use the guided WSL setup buttons:

1. **Install WSL** — enables the Windows Subsystem for Linux feature and installs the latest WSL release (WSL 2 or later).
2. **Install Distro** — imports the bundled Ubuntu 24.04 image with Java, Docker and Nextflow.

The setup works whatever the Windows display language. If it fails, ensure Windows is up to date and virtualization is enabled in your BIOS.

### macOS: "Docker not found"

Install [Docker Desktop for Mac](https://www.docker.com/products/docker-desktop/) and ensure it is running (the whale icon should appear in your menu bar).

## Web deployment

```{warning}
Web server mode is **experimental** and not fully supported. Some features may behave differently or be unavailable compared to the desktop application.
```

### The web server won't start

Make sure you have run `npm run build` first — the server depends on compiled output in `dist/`.

### Can I run the web server behind a reverse proxy?

Yes. The server listens on port 3030 by default. Configure nginx, Caddy, or another reverse proxy to forward requests to `http://localhost:3030`.
