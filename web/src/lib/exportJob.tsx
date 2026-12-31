// Makes an export for review in the background: a notice with a progress bar shows at once, and the
// file downloads (or is copied) when it's ready, whatever page is open by then.

import type { ReactNode } from 'react';
import { Button, Progress, Stack, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { toRequestError } from './api';
import { downloadText } from './csv';
import { EXPORT_PARTS, loadExportData } from './exportData';
import { buildExport, exportFileName, exportText, type ExportFormat, type ExportOptions } from './reviewExport';
import { fileStamp } from './time';

export interface ExportRequest {
  /** How many days back the data has to reach. */
  days: number;
  format: ExportFormat;
  options: Omit<ExportOptions, 'generatedAt'>;
  how: 'download' | 'copy';
}

let jobs = 0;

export function saveExport(text: string, req: { format: ExportFormat; options: Pick<ExportOptions, 'objective'> }): string {
  const name = exportFileName(req.options.objective, req.format, fileStamp());
  downloadText(name, text, req.format === 'json' ? 'application/json' : 'text/markdown;charset=utf-8');
  return name;
}

export async function exportInBackground(req: ExportRequest): Promise<void> {
  const id = `review-export-${++jobs}`;
  const load = loadExportData(req.days);
  const progress = () => ({
    id,
    color: 'blue',
    title: 'Preparing your export',
    message: (
      <Stack gap={6}>
        <Text size="sm">
          {load.done < EXPORT_PARTS ? `Loading the last ${req.days === 1 ? '24 hours' : `${req.days} days`}.` : 'Writing the file.'} It{' '}
          {req.how === 'copy' ? 'copies' : 'downloads'} by itself: carry on, but keep this browser tab open.
        </Text>
        <Progress value={10 + (80 * load.done) / EXPORT_PARTS} striped animated aria-label="Export progress" />
      </Stack>
    ),
    autoClose: false as const,
    withCloseButton: false,
  });
  const update = () => notifications.update(progress());
  notifications.show(progress());
  load.listeners.add(update);
  try {
    const { data, loops, tasks } = await load.promise;
    update();
    // Lets the notice draw before the file is built.
    await new Promise((r) => setTimeout(r, 50));
    const text = exportText(buildExport({ data, loops, tasks }, { ...req.options, generatedAt: Date.now() }), req.format);
    const missing =
      !loops && !tasks
        ? ' The loops and tasks couldn’t be loaded.'
        : !loops
          ? ' The loops couldn’t be loaded.'
          : !tasks
            ? ' The tasks couldn’t be loaded.'
            : '';
    const finish = (title: string, message: ReactNode, autoClose: number | false = 8000) =>
      notifications.update({ id, color: missing ? 'yellow' : 'teal', title, message, autoClose, withCloseButton: true });
    if (req.how === 'download') {
      finish('Export downloaded', `${saveExport(text, req)}.${missing}`);
      return;
    }
    const copied = () => finish('Export copied', `Paste it into the reviewing agent.${missing}`);
    try {
      await navigator.clipboard.writeText(text);
      copied();
    } catch {
      // Some browsers only copy on a click, or while the page has the focus.
      finish(
        'Your export is ready',
        <Stack gap={6} align="flex-start">
          <Text size="sm">This browser copies only on a click.{missing}</Text>
          <Button
            size="compact-xs"
            onClick={() => {
              navigator.clipboard
                .writeText(text)
                .then(copied, () => finish('Export downloaded', `It couldn’t be copied, so it’s a file: ${saveExport(text, req)}.${missing}`));
            }}
          >
            Copy
          </Button>
        </Stack>,
        false,
      );
    }
  } catch (err) {
    notifications.update({
      id,
      color: 'red',
      title: "Couldn't make the export",
      message: toRequestError(err).message,
      autoClose: false,
      withCloseButton: true,
    });
  } finally {
    load.listeners.delete(update);
  }
}
