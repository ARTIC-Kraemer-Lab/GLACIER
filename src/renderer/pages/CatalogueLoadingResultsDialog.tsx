import React from 'react';
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  List,
  ListItem,
  ListItemIcon,
  ListItemText
} from '@mui/material';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import CancelIcon from '@mui/icons-material/Cancel';
import { useTranslation } from 'react-i18next';

export interface CatalogueParseResult {
  source: string;
  success: boolean;
  error?: string;
}

interface Props {
  open: boolean;
  results: CatalogueParseResult[];
  onClose: () => void;
  onRemove: (source: string) => void;
}

export default function CatalogueLoadingResultsDialog({ open, results, onClose, onRemove }: Props) {
  const { t } = useTranslation();

  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>{t('error.parsing-catalogue')}</DialogTitle>
      <DialogContent>
        <List dense>
          {results.map((result, index) => (
            <ListItem
              key={index}
              secondaryAction={
                !result.success && (
                  <Button color="error" size="small" onClick={() => onRemove(result.source)}>
                    {t('error.remove-failed-catalogue')}
                  </Button>
                )
              }
            >
              <ListItemIcon>
                {result.success ? (
                  <CheckCircleIcon color="success" />
                ) : (
                  <CancelIcon color="error" />
                )}
              </ListItemIcon>
              <ListItemText
                primary={result.source}
                secondary={
                  result.success
                    ? t('error.catalogue-parse-success', { source: result.source })
                    : t('error.catalogue-parse-failure', {
                        source: result.source,
                        error: result.error
                      })
                }
              />
            </ListItem>
          ))}
        </List>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} variant="contained">
          {t('common.close')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
