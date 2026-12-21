// Capacitor configuration used by .github/workflows/build-android-apk.yml
const config = {
  appId: 'com.handsmobile.app',
  appName: 'HandsMobile',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
    // Keep remote traffic HTTPS-only; loopback HTTP (127.0.0.1:4141) is allowed via network_security_config.xml
    allowNavigation: ['127.0.0.1', 'localhost'],
  },
  android: {
    allowMixedContent: true,
    backgroundColor: '#F6F7F9',
  },
};

export default config;
