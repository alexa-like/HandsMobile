import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { ApkAuthBridgeView } from './components/ApkAuthBridgeView.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { FirebaseProvider } from './components/FirebaseProvider.tsx';
import './index.css';

const isApkAuthRoute =
  typeof window !== 'undefined' && window.location.pathname.startsWith('/apk-auth');

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    {isApkAuthRoute ? (
      <ApkAuthBridgeView />
    ) : (
      <FirebaseProvider>
        <App />
      </FirebaseProvider>
    )}
  </ErrorBoundary>
);
