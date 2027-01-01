// Settings: shutting down a PC, project names, Claude Code settings per project, phone alerts, asset storage, the type pictures download as, hidden agents, the header's tabs and offline changes. Keys have their own tab (KeysPage).

import { AlertsSettings } from '../components/AlertsSettings';
import { AssetStorageSettings } from '../components/AssetStorageSettings';
import { HiddenAgents } from '../components/HiddenAgents';
import { OfflineSettings } from '../components/OfflineSettings';
import { PageHeader } from '../components/PageHeader';
import { PictureDownloadSettings } from '../components/PictureDownloadSettings';
import { ProjectNames } from '../components/ProjectNames';
import { ProjectSettings } from '../components/ProjectSettings';
import { ShutdownPc } from '../components/ShutdownPc';
import { TabsSettings } from '../components/TabsSettings';
import { useEffect } from 'react';
import { useLocation } from 'react-router';

export function SettingsPage() {
  const { hash } = useLocation();
  // The sync icon's "Settings" link opens at its section.
  useEffect(() => {
    if (hash) document.getElementById(hash.slice(1))?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [hash]);
  return (
    <>
      <PageHeader title="Settings" />
      <ShutdownPc />
      <ProjectNames />
      <ProjectSettings />
      <AlertsSettings />
      <AssetStorageSettings />
      <PictureDownloadSettings />
      <HiddenAgents />
      <TabsSettings />
      <OfflineSettings />
    </>
  );
}
