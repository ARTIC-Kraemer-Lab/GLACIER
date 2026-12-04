// renderers.ts
import { materialRenderers } from '@jsonforms/material-renderers';
import { FilePathControl } from './FilePathControl';
import { filePathTester, directoryPathTester } from './filePath.tester';
import {
  EnumArrayControl,
  EnumControl,
  OneOfEnumControl,
  enumArrayControlTester,
  enumControlTester,
  oneOfEnumControlTester
} from './EnumControls';
import VerticalCategorization, {
  verticalCategorizationTester
} from './VerticalCategorizationRenderer';
import { withHelpText } from './withHelpText';

const wrap = (tester: any, renderer: any) => withHelpText(tester, renderer);

export const renderers = [
  ...materialRenderers.map(({ tester, renderer }) => wrap(tester, renderer)),
  wrap(filePathTester, FilePathControl),
  wrap(directoryPathTester, FilePathControl),
  // Layouts do not carry help text; keep the categorization renderer untouched.
  { tester: verticalCategorizationTester, renderer: VerticalCategorization },
  // Enum options whose value is the empty string need a visible label in the
  // dropdown; the stock renderers collapse the row to nothing.
  wrap(enumControlTester, EnumControl),
  wrap(oneOfEnumControlTester, OneOfEnumControl),
  wrap(enumArrayControlTester, EnumArrayControl)
];
