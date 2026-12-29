import type { ReactNode } from 'react'
import { WindowsMode, useWindowsMode } from './workspaceMode'
import { ConfigProvider, type ThemeConfig } from 'antd'
import type { ArtworkName } from './workspaceIcons'
import ModuleArtwork from '../components/layout/ModuleArtwork'
import './WindowsWorkspace.css'
import './WindowsLoading.css'

const standardTheme: ThemeConfig = {}
const windowsTheme: ThemeConfig = {
  token: {
    colorPrimary: '#076fc3', colorInfo: '#076fc3', colorText: '#112d49',
    colorTextSecondary: '#495f77', colorBorder: '#c0d6ed', colorBorderSecondary: '#dce8f6',
    colorBgLayout: '#edf5ff', borderRadius: 10, borderRadiusLG: 16,
    fontFamily: "'Segoe UI Variable', 'Segoe UI', 'DM Sans', sans-serif",
  },
}

export function WorkspaceTheme({ windows, children }: { windows: boolean; children: ReactNode }) {
  return <WindowsMode.Provider value={windows}>
    <ConfigProvider theme={windows ? windowsTheme : standardTheme}>{children}</ConfigProvider>
  </WindowsMode.Provider>
}

export function WorkspaceIcon({ icon, children }: { icon: ArtworkName; children?: ReactNode }) {
  return useWindowsMode() ? <ModuleArtwork icon={icon} compact /> : children
}

