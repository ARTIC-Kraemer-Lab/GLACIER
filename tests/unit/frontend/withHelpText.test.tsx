import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { withHelpText } from '../../../src/renderer/pages/Parameters/withHelpText';

function DummyControl() {
  return <input aria-label="field" />;
}

const { renderer: HelpTextControl } = withHelpText(() => 1, DummyControl);

function renderControl(props: Record<string, unknown> = {}) {
  return render(<HelpTextControl {...props} />);
}

describe('withHelpText', () => {
  it('adds a tooltip on the control when help text is present', async () => {
    renderControl({
      uischema: {
        type: 'Control',
        scope: '#/properties/field',
        options: { helpText: 'More detail' }
      }
    });

    fireEvent.mouseOver(screen.getByLabelText('field'));
    await waitFor(() => expect(screen.getByRole('tooltip')).toHaveTextContent('More detail'));
  });

  it('renders the control directly when no help text is present', () => {
    renderControl({ uischema: { type: 'Control', scope: '#/properties/field' } });
    expect(screen.getByLabelText('field')).toBeInTheDocument();
    expect(screen.queryByTestId('help-text-control')).not.toBeInTheDocument();
  });

  it('renders the control directly when it is not visible', () => {
    renderControl({
      visible: false,
      uischema: { type: 'Control', options: { helpText: 'Hidden help' } }
    });
    expect(screen.queryByTestId('help-text-control')).not.toBeInTheDocument();
  });

  it('does not open the tooltip when hovering the description helper text', async () => {
    const WithHelper = () => (
      <>
        <input aria-label="field" />
        <div className="MuiFormHelperText-root" data-testid="helper">
          Description
        </div>
      </>
    );
    const { renderer: Wrapped } = withHelpText(() => 1, WithHelper);
    render(<Wrapped uischema={{ type: 'Control', options: { helpText: 'More detail' } }} />);

    fireEvent.mouseOver(screen.getByLabelText('field'));
    await waitFor(() => expect(screen.getByRole('tooltip')).toBeInTheDocument());

    fireEvent.mouseOver(screen.getByTestId('helper'));
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument());
  });

  it('hides the stock boolean tooltip in focus mode', async () => {
    let received: any;
    const Capture = (props: any) => {
      received = props;
      return <input aria-label="field" />;
    };
    const { renderer: Wrapped } = withHelpText(() => 1, Capture);
    render(
      <Wrapped
        schema={{ type: 'boolean' }}
        uischema={{
          type: 'Control',
          options: {
            description: 'Short description',
            helpText: 'Short description\n\nLonger help text',
            showUnfocusedDescription: false
          }
        }}
      />
    );
    expect(received.description).toBeUndefined();
    expect(screen.getByTestId('help-text-control')).toBeInTheDocument();
    fireEvent.mouseOver(screen.getByLabelText('field'));
    await waitFor(() =>
      expect(screen.getByRole('tooltip')).toHaveTextContent('Short description Longer help text')
    );
  });

  it('keeps boolean descriptions as helper text when descriptions are always shown', () => {
    let received: any;
    const Capture = (props: any) => {
      received = props;
      return <input aria-label="field" />;
    };
    const { renderer: Wrapped } = withHelpText(() => 1, Capture);
    render(
      <Wrapped
        description="Short description"
        schema={{ type: 'boolean', description: 'Short description' }}
        uischema={{
          type: 'Control',
          options: { helpText: 'Longer help text', showUnfocusedDescription: true }
        }}
      />
    );
    expect(received.description).toBe('Short description');
    expect(received.schema.description).toBe('Short description');
    expect(received.uischema.options.showUnfocusedDescription).toBe(true);
    expect(screen.getByTestId('help-text-control')).toBeInTheDocument();
  });
});
