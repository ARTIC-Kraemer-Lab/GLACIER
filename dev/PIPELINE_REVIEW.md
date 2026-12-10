# Pipeline UI review

This branch adds catalogue-defined pipelines (meta-workflows) to GLACIER.

## Run it

```bash
npm install
npm run review
```

Then use the GLACIER window that opens.

`npm run review` builds the backend and frontend, creates a disposable library
under `dev/review-library/` from the committed fixtures, and launches the
Electron app. The library is recreated on every run. If the bundled
Nextflow/JRE is missing it is built first.

## Test pipelines

Open **Library**. The User collection includes:

| Pipeline | Use |
|---|---|
| emit-consume (auto) | Runs two stages automatically and passes a file between them. |
| emit-consume (checkpoint) | Same chain, but pauses before the second stage. |
| branching consumers | One producer feeding two consumers. |
| failure chain | Fails on the first stage and skips the second. |
| required input | First stage needs a file; Start is blocked until it is supplied. |
| cancel chain | Long first stage for testing cancellation. |

## What to try

1. Open **emit-consume (auto)**, review the stage parameters, and Start.
2. Check the grouped output under the documents directory:
   `dev/review-library/documents/output/pipelines/<run>/`.
3. Open **emit-consume (checkpoint)** and confirm the checkpoint prompt.
4. Open **required input** and try to Start without supplying a file.
5. Open **failure chain**, then retry from the failed stage.
6. Open **cancel chain** and cancel the running pipeline.
7. Return to **Instances** and check the pipeline rows and waiting badge.

The bundled review fixtures are intentionally small so stages complete quickly.

## Org-local test catalogue

A second, org-local catalogue is available for testing the external install
flow:

<https://github.com/ARTIC-Kraemer-Lab/glacier-test-catalogue>

It references two tiny org-local workflows:

- `ARTIC-Kraemer-Lab/glacier-test-emit`
- `ARTIC-Kraemer-Lab/glacier-test-consume`

Use **Library → Actions → Add catalogue** to add it. The pipeline cards should
show that their workflows are not installed; use the card's **Install required
workflows** action, then launch the test pipelines.
