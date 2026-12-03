import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import CatalogueLoadingResultsDialog from '../../../src/renderer/pages/CatalogueLoadingResultsDialog';

const results = [
  { source: 'owner/fresh-catalogue', success: true },
  {
    source: 'owner/workflow-repo@main',
    success: false,
    error: 'Not a GLACIER catalogue: catalogue.json was not found.'
  }
];

describe('CatalogueLoadingResultsDialog', () => {
  it('only offers removal for failed entries', () => {
    render(
      <CatalogueLoadingResultsDialog open results={results} onClose={vi.fn()} onRemove={vi.fn()} />
    );

    expect(screen.getByText('owner/fresh-catalogue')).toBeInTheDocument();
    expect(screen.getByText('owner/workflow-repo@main')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'error.remove-failed-catalogue' })).toHaveLength(
      1
    );
  });

  it('removes the failed catalogue source', () => {
    const onRemove = vi.fn();

    render(
      <CatalogueLoadingResultsDialog open results={results} onClose={vi.fn()} onRemove={onRemove} />
    );

    fireEvent.click(screen.getByRole('button', { name: 'error.remove-failed-catalogue' }));

    expect(onRemove).toHaveBeenCalledWith('owner/workflow-repo@main');
  });
});
