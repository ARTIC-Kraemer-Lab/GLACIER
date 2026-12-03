import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import QueryAddCatalogueDialog from '../../../src/renderer/pages/Library/QueryAddCatalogueDialog';

describe('QueryAddCatalogueDialog', () => {
  it('shows the backend rejection reason', async () => {
    const reason =
      'owner/workflow is not a GLACIER catalogue: catalogue.json was not found on "main".';
    const action = vi.fn().mockRejectedValue(new Error(reason));

    render(<QueryAddCatalogueDialog open action={action} onClose={vi.fn()} />);

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'owner/workflow' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.okay' }));

    expect(await screen.findByText(reason)).toBeInTheDocument();
    expect(action).toHaveBeenCalledWith('owner/workflow', '');
  });

  it('falls back to the translated message when no reason is available', async () => {
    const action = vi.fn().mockRejectedValue(new Error(''));

    render(<QueryAddCatalogueDialog open action={action} onClose={vi.fn()} />);

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'owner/workflow' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.okay' }));

    expect(
      await screen.findByText('library.add-catalogue-dialog.error-unable-to-add')
    ).toBeInTheDocument();
  });
});
