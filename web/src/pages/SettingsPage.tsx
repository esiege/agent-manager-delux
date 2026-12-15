// Settings: Claude Code settings per project, phone alerts, asset storage, hidden agents and the header's tabs. Keys have their own tab (KeysPage).

import { AlertsSettings } from '../components/AlertsSettings';
import { AssetStorageSettings } from '../components/AssetStorageSettings';
import { HiddenAgents } from '../components/HiddenAgents';
import { PageHeader } from '../components/PageHeader';
import { ProjectSettings } from '../components/ProjectSettings';
import { TabsSettings } from '../components/TabsSettings';

export function SettingsPage() {
  return (
    <>
      <PageHeader title="Settings" />
      <ProjectSettings />
      <AlertsSettings />
      <AssetStorageSettings />
      <HiddenAgents />
      <TabsSettings />
    </>
  );
}
