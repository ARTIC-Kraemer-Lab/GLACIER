(settings)=

# Settings

Open the **Settings** page from the left sidebar (the gear icon). It has eight tabs:

## General

| Setting | Description |
|---------|-------------|
| **Config folder path** | Location where catalogues and cloned workflow repositories are stored. |
| **Data folder path** | Location where instance run data is stored. |
| **Permit add catalogues** | Allow adding new catalogues (on/off). |
| **Permit modify catalogues** | Allow hiding/removing catalogue sections and workflows (on/off). |
| **Permit import shards** | Allow importing `.shard` files (on/off). |
| **Permit add repos** | Allow adding user workflow repositories (on/off). |

The config and data paths default to:

- **Packaged app**: Electron's `userData` directory for config, and `~/GLACIER` for data.
- **Web mode**: `~/GLACIER/Library` for config and `~/GLACIER` for data.

The default locations and the output/store locations can be changed through **Change storage locations**. Use local folders: cloud-synced folders such as OneDrive, iCloud Drive, Dropbox, or Google Drive, and macOS-protected folders such as Documents, Desktop, or Downloads can prevent Docker and Nextflow from accessing run data.

> The internal setting key remains `documentsPath` for backward compatibility; the user-facing name is **Data folder**.

## Visual options

| Setting | Description |
|---------|-------------|
| **Dark mode** | Toggle between light and dark themes. |

## Language

GLACIER supports multiple languages. Currently available:

- **English**
- **Français**

Select your preferred language from the dropdown. The UI updates immediately.

## Environment

This tab shows system resource information and provides tools for managing dependencies:

| Section | Details |
|---------|---------|
| **System resources** | CPU cores and total memory detected on your machine. |
| **Nextflow** | Status check — whether Nextflow is accessible (via the bundled JRE). |
| **Docker** | Status check — whether Docker is installed and running. |
| **WSL 2 or later** (Windows only) | Guided setup to install or configure the GLACIER WSL distro with Java, Docker, and Nextflow. |

Action buttons on this tab allow you to:

- **Download Docker Desktop** (macOS/Linux) — opens the Docker website.
- **Install WSL** (Windows) — enables the Windows Subsystem for Linux feature and installs the latest WSL release (WSL 2 or later).
- **Install Distro** (Windows) — imports the bundled Ubuntu 24.04 image and its required dependencies.

## Troubleshooting

The **Collect logs** button writes a single text report for a bug report. The report includes system and Docker information, GLACIER settings, the launch parameters and config, Nextflow logs, the output trace, failed work-directory task output, and the current session's in-app and backend logs.

When opened from Settings, the report automatically includes the most recently active workflow instance. You can also collect a report for a specific run from **Monitor → Actions → Collect logs** or from the instance list.

> The report contains local file paths, parameter values and possibly sample identifiers. Review it before sharing it with anyone.

## Advanced options

| Setting | Description |
|---------|-------------|
| **Disable schema validation** | Bypass `nextflow_schema.json` validation when launching workflows. Use this if a workflow has a malformed schema. |
| **Show hidden params** | Display parameters that the workflow schema marks as hidden. |
| **Remember last used parameters** | Start new instances from the values changed in the last launched run of the same workflow entry. Output and store directories are always recalculated. Disable to always start from catalogue/schema defaults. |
| **Ask before pipeline stages** | Default checkpoint policy for pipelines that do not set one. Pipeline and step definitions can override it. |
| **Keep GLACIER running in the background** | When the window is closed, keep the process alive in the tray so pipelines can continue between stages. Explicitly quitting still stops scheduling. |
| **Always show parameter descriptions** | Keep schema descriptions visible below every field. When off, descriptions appear only while a field has focus; read-only run summaries will not show them. |
| **Auto-resolve store_dir** | When creating an instance of a workflow that defines a `store_dir`, `storedir`, or `store-dir` parameter, automatically set it to `{dataFolder}/store_dir` and create the directory. The parameter is overwritten even if it carries a default from the schema. Note: this is a custom parameter convention, *not* Nextflow's built-in `storeDir` process directive. |

## Licenses

Lists open-source licenses for GLACIER and its dependencies.
