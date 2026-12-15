// Settings: where the Assets tab's files are kept, and how much they take.
import { Anchor, Paper, Text, Title } from '@mantine/core';
import { Link } from 'react-router';
import { api } from '../lib/api';
import { usePolling } from '../lib/usePolling';
import { LoadError, TableSkeleton } from './States';

const load = (signal: AbortSignal) => api.assets(signal);

function size(bytes: number): string {
  return bytes < 1024 ** 3 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

export function AssetStorageSettings() {
  const { data, error, refresh } = usePolling('assets', load, { intervalMs: null });
  const ready = data?.assets.filter((a) => a.status === 'ready') ?? [];
  return (
    <>
      <Title order={2} size="h4" mt="xl" mb={4}>
        Asset storage
      </Title>
      <Text size="sm" c="dimmed" mb="sm">
        Where the files on the <Anchor component={Link} to="/assets">Assets</Anchor> tab are kept. Nothing to sign in to: they're in the manager's own storage, private to you and
        your agents' keys, and kept until you delete them.
      </Text>
      {!data ? (
        error ? (
          <LoadError message={error.message} onRetry={refresh} />
        ) : (
          <TableSkeleton rows={1} />
        )
      ) : (
        <Paper withBorder p="sm" radius="md">
          <Text size="sm">
            {data.storage === 'azure' ? "The manager's Azure storage" : data.storage === 'folder' ? 'A folder on this computer (local run)' : 'None set up: assets are off'}
            {data.storage ? ` · ${ready.length} files · ${size(ready.reduce((sum, a) => sum + a.bytes, 0))}` : ''}
          </Text>
        </Paper>
      )}
    </>
  );
}
