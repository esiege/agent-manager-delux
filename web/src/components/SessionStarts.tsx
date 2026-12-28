// What each project's sessions load before any work: read again by every request, and compacting
// doesn't remove it. The files' sizes come from the PCs (estimates); the starts are measured.

import {
  startupAdvice,
  startupTokens,
  startupTooLong,
  type ConnectorsResponse,
  type StartPart,
  type StartupFile,
} from '@agent-manager-delux/shared';
import { Alert, Badge, Group, Paper, Progress, Stack, Text } from '@mantine/core';
import { IconAlertTriangle } from '@tabler/icons-react';
import { EmptyState } from './States';

const kilo = (n: number) => (n < 950 ? String(Math.round(n / 10) * 10) : n < 9950 ? `${(n / 1000).toFixed(1)}K` : `${Math.round(n / 1000)}K`);
const fold = (s: string) => s.toLowerCase();

const PART_LABEL: Record<Exclude<StartPart, 'instructions'>, string> = {
  skills: 'List of skills',
  connectors: "Connectors' instructions",
  tools: 'List of tools to load',
  agents: 'List of sub-agent types',
};

type Row = { key: string; label: string; tokens: number; note?: string; tooLong?: StartupFile };

interface Project {
  project: string;
  rows: Row[];
  session: { tokens: number; largest: number; count: number } | null;
  sub: { tokens: number; largest: number; count: number } | null;
  loops: { loop: string; tokens: number }[];
}

/** The same file from several PCs once, at its longest. */
function longest(files: StartupFile[]): StartupFile[] {
  const by = new Map<string, StartupFile>();
  for (const f of files) if ((by.get(f.name)?.chars ?? 0) < f.chars) by.set(f.name, f);
  return [...by.values()];
}

export function startupProjects(data: ConnectorsResponse): Project[] {
  const names = new Map<string, string>();
  for (const i of data.inventories) if (i.project && i.startup) names.set(fold(i.project), i.project);
  for (const s of data.starts ?? []) names.set(fold(s.project), names.get(fold(s.project)) ?? s.project);
  return [...names]
    .map(([key, project]) => {
      const own = data.inventories.filter((i) => i.project && fold(i.project) === key);
      const pcs = new Set(own.map((i) => i.machine));
      const personal = data.inventories.filter((i) => !i.project && (!pcs.size || pcs.has(i.machine)));
      const find = (sub: boolean) => (data.starts ?? []).find((s) => fold(s.project) === key && s.sub === sub) ?? null;
      const session = find(false);
      const rows: Row[] = longest([...own, ...personal].flatMap((i) => i.startup ?? [])).map((f) => ({
        key: f.name,
        label: f.name,
        tokens: startupTokens(f.chars),
        ...(f.kind === 'personal' ? { note: 'every project' } : {}),
        ...(startupTooLong(f) ? { tooLong: f } : {}),
      }));
      for (const [part, label] of Object.entries(PART_LABEL)) {
        const tokens = session?.parts[part as StartPart];
        if (tokens) rows.push({ key: part, label, tokens });
      }
      const known = rows.reduce((n, r) => n + r.tokens, 0);
      if (session && session.tokens - known > 1000) rows.push({ key: 'rest', label: "The rest: Claude Code's own instructions and tools, the first prompt", tokens: session.tokens - known });
      rows.sort((a, b) => b.tokens - a.tokens);
      const loops = (data.loopInstructions ?? []).filter((l) => fold(l.project) === key).map((l) => ({ loop: l.loop, tokens: startupTokens(l.chars) }));
      return { project, rows, session, sub: find(true), loops: loops.sort((a, b) => b.tokens - a.tokens) };
    })
    .sort((a, b) => (b.session?.tokens ?? 0) - (a.session?.tokens ?? 0) || a.project.localeCompare(b.project));
}

/** The files that are far too long, on every view of the tab. Nothing when none is. */
export function StartupWarnings({ data, project }: { data: ConnectorsResponse; project: string | null }) {
  const found = new Map<string, { file: StartupFile; projects: string[] }>();
  for (const p of startupProjects(data)) {
    if (project && fold(p.project) !== fold(project)) continue;
    for (const r of p.rows) {
      if (!r.tooLong) continue;
      const key = r.tooLong.kind === 'personal' ? r.key : `${p.project} ${r.key}`;
      found.set(key, { file: r.tooLong, projects: [...(found.get(key)?.projects ?? []), p.project] });
    }
  }
  if (!found.size) return null;
  return (
    <Stack gap="xs" mb="md">
      {[...found].map(([key, { file, projects }]) => (
        <Alert key={key} color="orange" icon={<IconAlertTriangle size={18} />} title={`${file.kind === 'personal' ? file.name : `${projects[0]}: ${file.name}`} is far too long`}>
          About {kilo(startupTokens(file.chars))} tokens ({file.chars.toLocaleString()} characters), read again by every request of {file.kind === 'personal' ? 'every session' : 'its sessions'}. {startupAdvice(file.kind)}
        </Alert>
      ))}
    </Stack>
  );
}

function ProjectStart({ p }: { p: Project }) {
  const most = Math.max(1, ...p.rows.map((r) => r.tokens));
  return (
    <Paper withBorder radius="md" p="md">
      <Text fw={600}>{p.project}</Text>
      <Text size="sm" c="dimmed" mb="sm">
        {p.session
          ? `Its sessions start at about ${kilo(p.session.tokens)} tokens (${p.session.count} in 7 days, the largest ${kilo(p.session.largest)}).`
          : 'No session has started there since this is measured.'}
        {p.sub && ` Its sub-agents start at about ${kilo(p.sub.tokens)} (${p.sub.count}).`}
      </Text>
      <Stack gap={8}>
        {p.rows.map((r) => (
          <div key={r.key}>
            <Group justify="space-between" wrap="nowrap" gap="xs">
              <Group gap={6} style={{ minWidth: 0 }}>
                <Text size="sm" style={{ overflowWrap: 'anywhere' }}>
                  {r.label}
                </Text>
                {r.note && (
                  <Badge size="xs" variant="light" color="gray">
                    {r.note}
                  </Badge>
                )}
                {r.tooLong && (
                  <Badge size="xs" color="orange">
                    Too long
                  </Badge>
                )}
              </Group>
              <Text size="sm" fw={600} style={{ whiteSpace: 'nowrap' }}>
                {kilo(r.tokens)}
              </Text>
            </Group>
            <Progress value={(r.tokens / most) * 100} size="sm" color={r.tooLong ? 'orange' : r.key === 'rest' ? 'gray' : undefined} aria-hidden />
          </div>
        ))}
      </Stack>
      {p.loops.length > 0 && (
        <Text size="xs" c="dimmed" mt="sm">
          Loops' instructions, read at each run: {p.loops.map((l) => `${l.loop} ${kilo(l.tokens)}`).join(', ')}.
        </Text>
      )}
    </Paper>
  );
}

export function SessionStarts({ data, project }: { data: ConnectorsResponse; project: string | null }) {
  const list = startupProjects(data).filter((p) => !project || fold(p.project) === fold(project));
  if (!list.length) return <EmptyState title="Nothing measured yet">Each PC sends the sizes when a session starts there, once its agentctl has updated itself.</EmptyState>;
  return (
    <Stack gap="md">
      <Text size="sm" c="dimmed">
        What a session holds before any work, in tokens. Every request reads it again, and compacting doesn't remove it. The totals are measured. The parts are estimates from their length: a dense file (code, tables, names) can take twice as much, and that shows under the rest.
      </Text>
      {list.map((p) => (
        <ProjectStart key={p.project} p={p} />
      ))}
    </Stack>
  );
}
