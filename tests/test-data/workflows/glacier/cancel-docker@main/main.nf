nextflow.enable.dsl=2

process TASK {
  debug true
  container 'ubuntu:24.04'

  script:
  """
  exec cancel_task.sh
  """
}

workflow {
  TASK()
}
