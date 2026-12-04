import type { UISchemaElement } from '@jsonforms/core';

type JSONSchema = any;

// Build a JSON Forms UI schema with Categories from `definitions`/`$defs`/`allOf`
export function buildUISchema(
  schema: JSONSchema,
  opts?: {
    showHidden?: boolean;
    alwaysShowDescriptions?: boolean;
  }
): UISchemaElement {
  const showHidden = !!opts?.showHidden;
  const alwaysShowDescriptions = opts?.alwaysShowDescriptions !== false;

  // Help text is separate from the description: description is rendered below
  // the control and help_text is shown in a tooltip on hover.
  function helpTextFor(property: Record<string, any> | undefined): string | undefined {
    const help = property?.help_text;
    if (typeof help !== 'string' || !help) return undefined;
    if (property?.description === help) return undefined;
    return help;
  }

  function isBooleanProperty(property: Record<string, any> | undefined): boolean {
    const type = property?.type;
    return Array.isArray(type) ? type.includes('boolean') : type === 'boolean';
  }

  function controlOptions(property: Record<string, any> | undefined) {
    const helpText = helpTextFor(property);
    return {
      description: property?.description,
      // Boolean controls cannot be focused, so in focus-only mode their
      // description and help text are combined into a single tooltip.
      helpText:
        !alwaysShowDescriptions && isBooleanProperty(property) && property?.description && helpText
          ? [property.description, helpText].join('\n\n')
          : helpText,
      showUnfocusedDescription: alwaysShowDescriptions
    };
  }

  const categories = Object.entries(schema?.$defs || schema?.definitions || {})
    .map(([key, def]: [string, Record<string, any>]) => {
      let defKey = key.replace('#/definitions/', '');
      defKey = defKey.replace('#/$defs/', '');
      if (!def || def.type !== 'object') return null;

      const props = def.properties ?? {};
      const propKeys = Object.keys(props).filter((k) => {
        const hiddenVal = props[k]?.hidden;
        const isHidden = hiddenVal === true || hiddenVal === 'true' || hiddenVal === 'True';
        return showHidden || !isHidden;
      });

      if (propKeys.length === 0) return null;

      return {
        type: 'Category',
        label: def.title ?? defKey,
        elements: [
          {
            type: 'Group',
            label: def.description ?? def.title ?? defKey,
            elements: propKeys.map((k) => ({
              type: 'Control',
              // Because definitions are merged via allOf, the effective location
              // of each field is at the root: #/properties/<propName>
              scope: `#/properties/${k}`,
              // Optional: pass descriptions/help_text via options to surface as tooltips
              options: controlOptions(props[k])
            }))
          }
        ]
      };
    })
    .filter(Boolean);

  // Also pick up any *root-level* properties not covered in allOf
  const allDefPropNames = new Set(
    (schema.allOf ?? [])
      .map((e: any) => e?.$ref?.replace('#/$defs/', ''))
      .map((e: any) => e?.$ref?.replace('#/definitions/', ''))
      .filter(Boolean)
      .flatMap((key: string) =>
        Object.keys(
          (schema.$defs?.[key]?.properties ?? {}) || (schema.definitions?.[key]?.properties ?? {})
        )
      )
  );

  const rootProps = Object.keys(schema.properties ?? {}).filter((k) => {
    if (allDefPropNames.has(k)) return false;
    const hiddenVal = schema.properties?.[k]?.hidden;
    const isHidden = hiddenVal === true || hiddenVal === 'true' || hiddenVal === 'True';
    return showHidden || !isHidden;
  });

  if (rootProps.length > 0) {
    categories.push({
      type: 'Category',
      label: 'General',
      elements: [
        {
          type: 'Group',
          label: 'General',
          elements: rootProps.map((k) => ({
            type: 'Control',
            scope: `#/properties/${k}`,
            options: controlOptions(schema.properties?.[k])
          }))
        }
      ]
    });
  }

  const advOptField = 'Launch settings';
  const advProps = Object.keys(schema[advOptField] ?? {}).filter((k) => {
    if (allDefPropNames.has(k)) return false;
    const hiddenVal = schema[advOptField]?.[k]?.hidden;
    const isHidden = hiddenVal === true || hiddenVal === 'true' || hiddenVal === 'True';
    return showHidden || !isHidden;
  });

  if (advProps.length > 0) {
    categories.push({
      type: 'Category',
      label: advOptField,
      elements: [
        {
          type: 'Group',
          label: advOptField,
          elements: advProps.map((k) => ({
            type: 'Control',
            scope: `#/${advOptField}/${k}`,
            options: controlOptions(schema[advOptField]?.[k])
          }))
        }
      ]
    });
  }

  // Fall back to Vertical if nothing was built
  if (categories.length === 0) {
    return {
      type: 'Vertical',
      elements: Object.keys(schema.properties ?? {}).map((k) => ({
        type: 'Control',
        scope: `#/properties/${k}`
      }))
    };
  }

  return {
    type: 'Categorization',
    elements: categories as any
  };
}
