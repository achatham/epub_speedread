import { useEffect } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';

interface DeviceLogicProps {
  isPlaying: boolean;
  isReadingAloud: boolean;
  isSynthesizing: boolean;
}

export function useDeviceLogic({ isPlaying, isReadingAloud, isSynthesizing }: DeviceLogicProps) {
  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW();

  // PWA Background Update
  useEffect(() => {
    if (!needRefresh) return;

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden' && !isPlaying && !isReadingAloud && !isSynthesizing) {
        console.log('[PWA] Updating in background...');
        updateServiceWorker(true);
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [needRefresh, isPlaying, isReadingAloud, isSynthesizing, updateServiceWorker]);
}
