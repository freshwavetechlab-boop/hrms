import type { ThemeConfig } from 'antd'

export const peopleHubTheme: ThemeConfig = {
  token: {
    colorPrimary: '#c13f55', colorInfo: '#6d3fe0', colorSuccess: '#167650', colorError: '#b7364b',
    colorWarning: '#a66e03', colorText: '#2b2340', colorTextSecondary: '#655976', colorBorder: '#f0e6d8',
    colorBgContainer: '#fff', colorBgElevated: '#fffaf3', colorFillAlter: '#fff8ee',
    fontFamily: 'Nunito, system-ui, sans-serif', borderRadius: 14, controlHeight: 38,
  },
  components: {
    Button: { fontWeightStrong: 800, colorPrimary: '#c13f55' },
    Drawer: { colorBgElevated: '#fff8ee', fontWeightStrong: 800 },
    Table: { colorFillAlter: '#fff3d1', colorBorderSecondary: '#f0e6d8' },
    Segmented: { colorBgLayout: '#f0e6d8', colorBgElevated: '#efe7ff' },
  },
}
