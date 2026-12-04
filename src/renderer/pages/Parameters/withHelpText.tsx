import React from 'react';
import { Box, Tooltip } from '@mui/material';

/**
 * Wrap a JSON Forms renderer so schemas that provide a longer `help_text`
 * expose it as a tooltip when hovering the control. Descriptions remain
 * visible below the control as helper text.
 */
export function withHelpText(tester: any, Renderer: any) {
  const WrappedRenderer = (props: any) => {
    const helpText = props?.uischema?.options?.helpText;
    const [tooltipOpen, setTooltipOpen] = React.useState(false);

    if (!helpText || props?.visible === false) {
      return <Renderer {...props} />;
    }

    const alwaysVisible = props?.uischema?.options?.showUnfocusedDescription !== false;
    const schemaType = props?.schema?.type;
    const isBoolean = Array.isArray(schemaType)
      ? schemaType.includes('boolean')
      : schemaType === 'boolean';

    const tooltipText = String(helpText);
    // The stock boolean renderer uses the description prop as a tooltip when
    // descriptions are not always shown. Hide it so our combined tooltip is the
    // only one.
    const renderProps = isBoolean && !alwaysVisible ? { ...props, description: undefined } : props;

    return (
      <Box
        data-testid="help-text-control"
        sx={{ width: '100%' }}
        onMouseOver={(event) => {
          const target = event.target as HTMLElement;
          setTooltipOpen(!target.closest('.MuiFormHelperText-root'));
        }}
        onMouseLeave={() => setTooltipOpen(false)}
        onFocusCapture={() => setTooltipOpen(true)}
        onBlurCapture={() => setTooltipOpen(false)}
      >
        <Tooltip
          title={tooltipText}
          open={tooltipOpen}
          disableHoverListener
          disableFocusListener
          followCursor
          arrow
          placement="top"
        >
          <Box>
            <Renderer {...renderProps} />
          </Box>
        </Tooltip>
      </Box>
    );
  };
  WrappedRenderer.displayName = `withHelpText(${
    Renderer.displayName || Renderer.name || 'Control'
  })`;
  return { tester, renderer: WrappedRenderer };
}
