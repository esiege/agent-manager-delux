// The Reporting tab's "Export for review": a file of the numbers for an outside agent to review.
// The person picks what they want looked at (an objective, which sets the rest), the range, the
// project, how much detail and which sections, and says what the setup is; the file explains the
// numbers and asks the reviewer for an answer Claude Code can act on. See lib/reviewExport.

import {
  REPORTING_MAX_DAYS,
  type LoopView,
  type ReportingResponse,
  type TaskSummary,
} from '@agent-manager-delux/shared';
import {
  Alert,
  Anchor,
  Button,
  Checkbox,
  Group,
  Loader,
  Modal,
  Radio,
  ScrollArea,
  SegmentedControl,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Text,
  TextInput,
  Textarea,
} from '@mantine/core';
import { IconCopy, IconDownload, IconFileExport } from '@tabler/icons-react';
import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { api, toRequestError } from '../lib/api';
import { downloadText } from '../lib/csv';
import { notifyError, notifySuccess } from '../lib/notify';
import { lookup } from '../lib/reporting';
import {
  DEFAULT_BACKGROUND,
  EXPORT_DETAILS,
  EXPORT_OBJECTIVES,
  EXPORT_SECTIONS,
  buildExport,
  exportFileName,
  exportText,
  objectiveInfo,
  type ExportDetail,
  type ExportFormat,
  type ExportObjective,
  type ExportSectionId,
} from '../lib/reviewExport';
import { fileStamp } from '../lib/time';

const DAY_MS = 86_400_000;

const RANGES = [
  { value: '1', label: '24 hours' },
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: '365', label: '1 year' },
  { value: 'custom', label: 'Custom' },
];

/** What this browser keeps between exports: the person's background, and the file format. */
const SAVED_KEY = 'am-review-export';
interface Saved {
  background?: string;
  format?: ExportFormat;
}
function readSaved(): Saved {
  try {
    const raw = JSON.parse(localStorage.getItem(SAVED_KEY) ?? 'null') as unknown;
    return raw && typeof raw === 'object' ? (raw as Saved) : {};
  } catch {
    return {};
  }
}
function save(change: Saved) {
  try {
    localStorage.setItem(SAVED_KEY, JSON.stringify({ ...readSaved(), ...change }));
  } catch {
    // Private mode or full: the next export starts from the defaults.
  }
}

/** "2026-12-08", local. */
function dateInput(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
/** A date input's local midnight, ms; NaN when it's not a date. */
function dateMs(value: string): number {
  const [y, m, d] = value.split('-').map(Number);
  return y && m && d ? new Date(y, m - 1, d).getTime() : NaN;
}

function kb(chars: number): string {
  return chars < 1024 * 1024 ? `${Math.max(1, Math.round(chars / 1024))} KB` : `${(chars / 1024 / 1024).toFixed(1)} MB`;
}
/** About 4 characters a token. */
function tokensText(chars: number): string {
  const t = chars / 4;
  return t < 1000 ? `${Math.round(t)}` : t < 1_000_000 ? `${Math.round(t / 1000)}K` : `${(t / 1_000_000).toFixed(1)}M`;
}

/** The button in the Reporting tab's header, and the modal it opens. */
export function ReviewExportButton({ project }: { project: string | null }) {
  const [opened, setOpened] = useState(false);
  return (
    <>
      <Button variant="default" leftSection={<IconFileExport size={16} />} onClick={() => setOpened(true)}>
        Export for review
      </Button>
      <Modal opened={opened} onClose={() => setOpened(false)} title="Export for an outside review" size="min(980px, 94vw)" scrollAreaComponent={ScrollArea.Autosize}>
        {opened && <ExportForm initialProject={project} />}
      </Modal>
    </>
  );
}

interface Loaded {
  days: number;
  data: ReportingResponse;
}

function ExportForm({ initialProject }: { initialProject: string | null }) {
  const saved = useMemo(readSaved, []);
  const [objective, setObjective] = useState<ExportObjective>('health');
  const [detail, setDetail] = useState<ExportDetail>(objectiveInfo('health').detail);
  const [sections, setSections] = useState<ExportSectionId[]>(objectiveInfo('health').sections);
  const [ask, setAsk] = useState(objectiveInfo('health').ask);
  const [background, setBackground] = useState(saved.background ?? DEFAULT_BACKGROUND);
  const [format, setFormat] = useState<ExportFormat>(saved.format ?? 'markdown');
  const [range, setRange] = useState('30');
  const [customFrom, setCustomFrom] = useState(() => dateInput(Date.now() - 13 * DAY_MS));
  const [customTo, setCustomTo] = useState(() => dateInput(Date.now()));
  const [project, setProject] = useState<string | null>(initialProject);
  const [prompts, setPrompts] = useState(false);

  /** An objective is a preset: it sets the detail, the sections and the question. */
  const pickObjective = (id: ExportObjective) => {
    const o = objectiveInfo(id);
    setObjective(id);
    setDetail(o.detail);
    setSections(o.sections);
    setAsk(o.ask);
  };

  // The range: the last so many days, or whole local days from one date to another (today up to now).
  const openedAt = useMemo(() => Date.now(), []);
  const custom = range === 'custom';
  const customStart = dateMs(customFrom);
  const customEnd = Math.min(openedAt, dateMs(customTo) + DAY_MS);
  const rangeError = custom
    ? Number.isNaN(customStart) || Number.isNaN(customEnd)
      ? 'Pick both dates'
      : customStart >= customEnd
        ? 'The start has to be before the end'
        : openedAt - customStart > REPORTING_MAX_DAYS * DAY_MS
          ? `The manager keeps ${REPORTING_MAX_DAYS} days`
          : null
    : null;
  const from = custom ? customStart : openedAt - Number(range) * DAY_MS;
  const to = custom ? customEnd : openedAt;
  /** The data comes by whole days back from now. */
  const days = rangeError ? 0 : Math.min(REPORTING_MAX_DAYS, Math.max(1, Math.ceil((openedAt - from) / DAY_MS)));

  // The reporting data for the range, and the loops and tasks: loaded once, and the data again for a longer range.
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loops, setLoops] = useState<LoopView[] | null>(null);
  const [tasks, setTasks] = useState<TaskSummary[] | null>(null);
  const [extrasDone, setExtrasDone] = useState(false);
  useEffect(() => {
    const ctl = new AbortController();
    Promise.allSettled([api.loops(ctl.signal), api.tasks(ctl.signal)]).then(([l, t]) => {
      if (ctl.signal.aborted) return;
      if (l.status === 'fulfilled') setLoops(l.value.loops);
      if (t.status === 'fulfilled') setTasks(t.value.tasks);
      setExtrasDone(true);
    });
    return () => ctl.abort();
  }, []);
  const needDays = loaded && loaded.days >= days ? null : days;
  useEffect(() => {
    if (!needDays) return;
    const ctl = new AbortController();
    setLoadError(null);
    api
      .reporting(needDays, ctl.signal)
      .then((data) => setLoaded({ days: needDays, data }))
      .catch((err: unknown) => {
        if (!ctl.signal.aborted) setLoadError(toRequestError(err).message);
      });
    return () => ctl.abort();
  }, [needDays]);

  const projects = useMemo(() => {
    if (!loaded) return initialProject ? [initialProject] : [];
    const { projectOf } = lookup(loaded.data.agents);
    return [...new Set([...loaded.data.agents.map((a) => projectOf(a.id)), ...(initialProject ? [initialProject] : [])])].sort((a, b) => a.localeCompare(b));
  }, [loaded, initialProject]);

  // Typing in the text boxes shouldn't wait on building a large file.
  const deferredBackground = useDeferredValue(background);
  const deferredAsk = useDeferredValue(ask);
  const ready = !!loaded && loaded.days >= days && extrasDone && !rangeError;
  const doc = useMemo(
    () =>
      ready
        ? buildExport(
            { data: loaded!.data, loops, tasks },
            { objective, detail, sections, from, to, project, background: deferredBackground, ask: deferredAsk, prompts, generatedAt: Date.now() },
          )
        : null,
    [ready, loaded, loops, tasks, objective, detail, sections, from, to, project, deferredBackground, deferredAsk, prompts],
  );
  const text = useMemo(() => (doc ? exportText(doc, format) : ''), [doc, format]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      notifySuccess(`Copied: about ${tokensText(text.length)} tokens. Paste it into the reviewing agent.`);
    } catch (err) {
      notifyError(err, "Couldn't copy it: download the file instead");
    }
  };
  const download = () => {
    downloadText(exportFileName(objective, format, fileStamp()), text, format === 'json' ? 'application/json' : 'text/markdown;charset=utf-8');
  };

  const fullRows = detail === 'full';
  return (
    <Stack gap="lg">
      <Text size="sm" c="dimmed">
        One file of the numbers, with what they mean, to hand to an agent outside Agent Manager Delux for a second opinion. Paste its answer into Claude Code to
        act on it.
      </Text>

      <Radio.Group label="What should the reviewer look at?" description="Each sets the sections, detail and question below: change any of them after." value={objective} onChange={(v) => pickObjective(v as ExportObjective)}>
        <SimpleGrid cols={{ base: 1, sm: 2, md: 3 }} spacing="xs" mt="xs">
          {EXPORT_OBJECTIVES.map((o) => (
            <Radio.Card key={o.id} value={o.id} radius="md" p="sm">
              <Group wrap="nowrap" align="flex-start" gap="xs">
                <Radio.Indicator mt={2} />
                <div>
                  <Text size="sm" fw={600}>
                    {o.label}
                  </Text>
                  <Text size="xs" c="dimmed">
                    {o.description}
                  </Text>
                </div>
              </Group>
            </Radio.Card>
          ))}
        </SimpleGrid>
      </Radio.Group>

      <Stack gap="xs">
        <Group gap="sm" align="flex-end" wrap="wrap">
          <Stack gap={4}>
            <Text size="sm" fw={500}>
              Range
            </Text>
            <SegmentedControl aria-label="Range" data={RANGES} value={range} onChange={setRange} />
          </Stack>
          <Select label="Project" placeholder="All projects" data={projects} value={project} onChange={setProject} clearable searchable w={220} />
        </Group>
        {custom && (
          <Group gap="sm" align="flex-start">
            <TextInput type="date" label="From" value={customFrom} onChange={(e) => setCustomFrom(e.currentTarget.value)} w={180} />
            <TextInput type="date" label="To (the whole day)" value={customTo} onChange={(e) => setCustomTo(e.currentTarget.value)} w={180} error={rangeError} />
          </Group>
        )}
      </Stack>

      <Stack gap={4}>
        <Text size="sm" fw={500}>
          Detail
        </Text>
        <SegmentedControl aria-label="Detail" data={EXPORT_DETAILS.map((d) => ({ value: d.id, label: d.label }))} value={detail} onChange={(v) => setDetail(v as ExportDetail)} />
        <Text size="xs" c="dimmed">
          {EXPORT_DETAILS.find((d) => d.id === detail)!.description}
        </Text>
      </Stack>

      <Checkbox.Group label="Sections" description="The overview and the explanation of the numbers are always in." value={sections} onChange={(v) => setSections(v as ExportSectionId[])}>
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs" mt="xs">
          {EXPORT_SECTIONS.map((s) => (
            <Checkbox key={s.id} value={s.id} label={s.label} description={s.description} />
          ))}
        </SimpleGrid>
      </Checkbox.Group>
      {fullRows && sections.includes('activity') && (
        <Switch
          checked={prompts}
          onChange={(e) => setPrompts(e.currentTarget.checked)}
          label="Put the start of each prompt in the list of requests"
          description="Off by default: prompts can say more than you mean to hand to an outside agent."
        />
      )}

      <Textarea
        label="Background for the reviewer"
        description={
          <>
            What the setup is and what you're working toward. Kept in this browser for next time.{' '}
            {background !== DEFAULT_BACKGROUND && (
              <Anchor component="button" type="button" size="xs" onClick={() => {
                setBackground(DEFAULT_BACKGROUND);
                save({ background: undefined });
              }}>
                Back to the default
              </Anchor>
            )}
          </>
        }
        autosize
        minRows={3}
        maxRows={8}
        value={background}
        onChange={(e) => {
          setBackground(e.currentTarget.value);
          save({ background: e.currentTarget.value });
        }}
      />
      <Textarea label="What we want to know" description="The objective's question: make it yours." autosize minRows={3} maxRows={8} value={ask} onChange={(e) => setAsk(e.currentTarget.value)} />

      {loadError && (
        <Alert color="red" title="Couldn't load the numbers">
          {loadError}
        </Alert>
      )}
      {extrasDone && (!loops || !tasks) && (
        <Alert color="yellow">
          {!loops && !tasks ? "The loops and tasks couldn't be loaded" : !loops ? "The loops couldn't be loaded" : "The tasks couldn't be loaded"}: their sections will say so.
        </Alert>
      )}

      <Group justify="space-between" align="center" wrap="wrap" gap="sm" pt="xs" style={{ borderTop: '1px solid var(--mantine-color-default-border)' }}>
        <Group gap="sm" wrap="nowrap">
          <SegmentedControl
            size="xs"
            aria-label="Format"
            data={[
              { value: 'markdown', label: 'Markdown' },
              { value: 'json', label: 'JSON' },
            ]}
            value={format}
            onChange={(v) => {
              setFormat(v as ExportFormat);
              save({ format: v as ExportFormat });
            }}
          />
          <Text size="sm" c="dimmed">
            {doc ? `${kb(text.length)}, about ${tokensText(text.length)} tokens · ${doc.sections.length} sections` : rangeError ? '' : <Loader size="xs" />}
          </Text>
        </Group>
        <Group gap="sm">
          <Button variant="default" leftSection={<IconCopy size={16} />} disabled={!doc} onClick={copy}>
            Copy
          </Button>
          <Button leftSection={<IconDownload size={16} />} disabled={!doc} onClick={download}>
            Download
          </Button>
        </Group>
      </Group>
    </Stack>
  );
}
