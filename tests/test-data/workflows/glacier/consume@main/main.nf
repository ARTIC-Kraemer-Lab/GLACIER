#!/usr/bin/env nextflow
nextflow.enable.dsl=2

params.outdir = params.outdir ?: "./results"

process CONSUME {
    publishDir "${params.outdir}", mode: 'copy'

    input:
    path input_file

    output:
    path "consumed.txt"

    script:
    """
    set -euo pipefail
    test -f "${input_file}"
    echo "consumed" > consumed.txt
    cat "${input_file}" >> consumed.txt
    """
}

workflow {
    CONSUME(file(params.input_file))
}
