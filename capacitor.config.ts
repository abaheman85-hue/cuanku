import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.cuanku.app',
  appName: 'CuanKu',
  webDir: 'dist',
  android: {
    allowMixedContent: false,
  },
};

export default config;
