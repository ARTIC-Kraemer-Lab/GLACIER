import { describe, it, expect } from 'vitest';
import { buildUISchema } from '../../../src/renderer/pages/Parameters/buildUISchema';

describe('buildUISchema', () => {
  it('builds categories from $defs, excluding hidden properties', () => {
    const schema = {
      $defs: {
        Input: {
          type: 'object',
          title: 'Input Files',
          properties: {
            fasta: { type: 'string', description: 'FASTA file' },
            gff: { type: 'string', hidden: true }
          }
        }
      },
      properties: {}
    };
    const ui = buildUISchema(schema);
    expect(ui.type).toBe('Categorization');
    const catElements = (ui as any).elements?.[0]?.elements?.[0]?.elements;
    expect(catElements).toHaveLength(1);
    expect(catElements[0].scope).toBe('#/properties/fasta');
  });

  it('builds categories from legacy definitions key', () => {
    const schema = {
      definitions: {
        Params: {
          type: 'object',
          title: 'Parameters',
          properties: { threads: { type: 'integer' } }
        }
      },
      properties: {}
    };
    const ui = buildUISchema(schema);
    expect(ui.type).toBe('Categorization');
    expect((ui as any).elements[0].label).toBe('Parameters');
  });

  it('falls back to Vertical when no properties, definitions, or categories found', () => {
    const schema = {};
    const ui = buildUISchema(schema);
    expect(ui.type).toBe('Vertical');
  });

  it('shows hidden properties when showHidden option is true', () => {
    const schema = {
      $defs: {
        Input: {
          type: 'object',
          properties: {
            visible: { type: 'string' },
            secret: { type: 'string', hidden: true }
          }
        }
      },
      properties: {}
    };
    const ui = buildUISchema(schema, { showHidden: true });
    const scopes = (ui as any).elements[0].elements[0].elements.map((e: any) => e.scope);
    expect(scopes).toContain('#/properties/secret');
  });

  it('exposes help_text as a tooltip when a description is also present', () => {
    const schema = {
      $defs: {
        Input: {
          type: 'object',
          properties: {
            fasta: {
              type: 'string',
              description: 'Short summary',
              help_text: 'Longer guidance that cannot fit under the field'
            }
          }
        }
      },
      properties: {}
    };
    const ui = buildUISchema(schema) as any;
    const control = ui.elements[0].elements[0].elements[0];
    expect(control.options.description).toBe('Short summary');
    expect(control.options.helpText).toBe('Longer guidance that cannot fit under the field');
  });

  it('keeps help_text separate when no description is provided', () => {
    const schema = {
      properties: {
        fasta: {
          type: 'string',
          help_text: 'Only a help text is provided'
        }
      }
    };
    const ui = buildUISchema(schema) as any;
    const control = ui.elements[0].elements[0].elements[0];
    expect(control.options.description).toBeUndefined();
    expect(control.options.helpText).toBe('Only a help text is provided');
  });

  it('combines boolean description and help_text when descriptions are focus-only', () => {
    const schema = {
      properties: {
        verbose: {
          type: 'boolean',
          description: 'Print extra progress information.',
          help_text: 'Currently a no-op.'
        }
      }
    };
    const ui = buildUISchema(schema, { alwaysShowDescriptions: false }) as any;
    const control = ui.elements[0].elements[0].elements[0];
    expect(control.options.showUnfocusedDescription).toBe(false);
    expect(control.options.helpText).toBe(
      'Print extra progress information.\n\nCurrently a no-op.'
    );
  });

  it('keeps boolean help_text separate when descriptions are always shown', () => {
    const schema = {
      properties: {
        verbose: {
          type: 'boolean',
          description: 'Print extra progress information.',
          help_text: 'Currently a no-op.'
        }
      }
    };
    const ui = buildUISchema(schema, { alwaysShowDescriptions: true }) as any;
    const control = ui.elements[0].elements[0].elements[0];
    expect(control.options.showUnfocusedDescription).toBe(true);
    expect(control.options.helpText).toBe('Currently a no-op.');
  });
});
