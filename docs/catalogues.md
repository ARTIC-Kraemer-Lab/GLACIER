(catalogues)=

# Catalogues

A **catalogue** is a curated collection of workflow listings stored as a Git repository. Each catalogue contains a `catalogue.json` file that defines sections and the workflows within them.

## Adding a catalogue

1. Click the **Actions** button in the Library page.
2. Choose **Add a Catalogue**.
3. Enter the repository identifier in `owner/repo` format (e.g. `artic-network/glacier-catalogue`).

   You can also use a shorthand org name (e.g. `artic-network`), but this only works if that organisation has a repository named `glacier-catalogue`. When in doubt, use the full `owner/repo` form.

GLACIER checks that the repository contains a `catalogue.json` before cloning it to your config directory. Workflow repositories cannot be added as catalogues; use **Add Workflow** instead. A repository can only be added once — remove the existing catalogue first if you need to add it again.

If a catalogue folder is left behind by a failed add (for example, from an older GLACIER version), it is listed in the **Catalogue loading results** dialog with a **Remove** button.

## Browsing a catalogue

Catalogues are displayed as cards. The **ARTIC Network** catalogue is styled with a teal colour scheme and contains three sections:

### workshop
Contains:
- **amplicon-nf** — amplicon-based sequencing analysis (`artic-network/amplicon-nf`, latest version).
- **raccoon-nf** — recombinant analysis pipeline (`artic-network/raccoon-nf`, latest version).

### general
General-purpose workflows:
- **amplicon-nf** — same workflow as above, pinned to the `0.6.1` release.

### MPXV
Mpox virus analysis workflows with a distinct red colour scheme:
- **amplicon-nf** — MPXV-specific amplicon analysis.
- **squirrel-nf** — squirrel-related analysis (`artic-network/squirrel-nf`).

## Installing workflows from a catalogue

Each workflow card shows an **Install** button if the workflow is not yet cloned locally. Click it to clone the workflow repository.

You can also batch-install all workflows in a section or an entire catalogue using the **⋮** menu on the section or catalogue header, then selecting **Install all workflows**.

## Organising catalogue contents

Use the **⋮** menu on any section or workflow card:

| Action | Effect |
|--------|--------|
| **Hide section** | Collapses the section from view. Use *Show all workflows* on the catalogue menu to restore. |
| **Remove section** | Deletes the section from the local copy of `catalogue.json`. |
| **Hide repository** | Hides an individual workflow card. |
| **Remove repository** | Removes the workflow from its section in `catalogue.json`. |

> These modifications only affect your local copy of the catalogue. They are useful for decluttering.

## Checking for updates

For workflows tracked with `"version": "latest"`, GLACIER can check whether a newer commit is available on the default branch.

- Use **Check for updates** on a single workflow card, or on a section/catalogue to check all workflows at once.
- If an update is found, GLACIER will offer to pull the latest changes.

## Adding user workflows

You can add your own workflow repositories outside of any curated catalogue:

1. **Actions** → **Add Repository**.
2. Enter a display name, the GitHub URL, and optionally a version tag and description.
3. The workflow is added to a special **User collection** catalogue that GLACIER creates automatically.

## Removing a catalogue

Use the **⋮** menu on the catalogue card and select **Remove catalogue**. This deletes the cloned catalogue repository from disk — it does not affect any installed workflows.

## Default parameters

Each workflow entry in a catalogue can include a `parameters` object that provides default values for the Parameters form. When you create an instance from a catalogue entry that has default parameters, those values are pre-filled automatically.

Example `catalogue.json`:

```json
{
  "name": "My Catalog",
  "sections": [
    {
      "name": "Genomics",
      "workflows": [
        {
          "name": "amplicon-nf",
          "description": "Amplicon-based sequencing analysis",
          "repo": "artic-network/amplicon-nf",
          "version": "main",
          "parameters": {
            "outdir": "./results",
            "primer_set": "SARS-CoV-2/V1200"
          }
        }
      ]
    }
  ]
}
```

Each workflow entry can also include an optional `description`, which is shown on the workflow card (clamped to two lines, with the full text available on hover). It is display-only and is not used when launching the workflow.

### Catalogue-specific workflow configs

The same workflow repository can appear in more than one catalogue (or more than one section) with different defaults, hidden parameters and labels. Point the entry at a schema override file stored in the catalogue repository:

```json
{
  "name": "BDBV outbreak analysis",
  "repo": "INRB-UMIE/bdbv-genepi-nf",
  "version": "v1.2.0",
  "config": "configs/bdbv-genepi-nf/outbreak.yaml"
}
```

The `config` path is relative to the catalogue repository. YAML (`.yaml`/`.yml`) and JSON are accepted. A patch file can contain:

```yaml
title: BDBV outbreak analysis
defaults:
  primer_set: BDBV
hidden: [email, generate_report]
properties:
  primer_set:
    description: BDBV primer scheme
categories:
  Input/output options:
    order: [input, outdir, primer_set]
```

| Key | Effect |
|-----|--------|
| `title` | Sets the schema title (shown in schema metadata); the entry's `name` is used as the workflow label on the Parameters page |
| `defaults` | Values applied when a new instance is started |
| `hidden` | Parameters hidden from the form (still visible with **Show hidden params**) |
| `properties` | Patches any property in the workflow schema (description, enum, ...) |
| `categories` | Renames, reorders or hides parameters within a schema section |
| `outputs` | Named output paths, relative to the workflow results folder; used by [pipelines](pipelines.md) |

Hidden parameters are removed from the schema's `required` list so validation is not blocked. Unknown parameter names produce a warning on the Parameters page rather than failing the launch.

A file that contains a complete schema (`$schema`, `allOf`, `$defs`, ...) and none of the directive keys above is used as a full replacement for `nextflow_schema.json`. Prefer patch files: they keep working when the upstream schema adds parameters.

### Pipeline definitions

A catalogue can also define [pipelines](pipelines.md) that chain workflow entries together:

```json
{
  "pipelines": [
    {
      "name": "QC to BEAST",
      "steps": [
        { "id": "qc", "workflow": "QC + IQ-TREE" },
        {
          "id": "beast",
          "workflow": "BEAST",
          "inputs": { "input_dir": "qc:$outdir" }
        }
      ]
    }
  ]
}
```

Pipeline steps reference entries by display name and reuse their catalogue configs. Invalid pipelines are shown with an error on the Library card rather than preventing the rest of the catalogue from loading.

The effective merged schema is snapshotted into the instance directory when the instance is created, so later catalogue edits do not change an existing run.

The precedence for parameter values (highest to lowest) is:

1. **User settings** — Auto-resolved values like `outdir` and `store_dir` from GLACIER settings
2. **Last run** — Values the user changed on the most recent launched instance of the same workflow entry (disable with **Remember last used parameters**)
3. **Catalogue config** — The `defaults` object in the override file, over the entry's `parameters`
4. **Schema defaults** — Defaults defined in the workflow's `nextflow_schema.json`

This means catalogue defaults are a convenient starting point, and they can be overridden by remembered values, GLACIER's auto-resolution settings, or direct changes in the Parameters form. Use **Defaults** on the Parameters page to discard remembered and edited values.
