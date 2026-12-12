import { Capacitor } from '@capacitor/core';
import { LocalNotifications, LocalNotificationSchema } from '@capacitor/local-notifications';
import { ActiveTab } from '../types';

export interface SystemNotificationOptions {
  url?: string;
  tag?: string;
  id?: number;
  playSound?: boolean;
  tab?: ActiveTab;
  targetId?: string;
  subject?: string;
}

export interface ScheduledReminderPayload {
  numericId: number;
  title: string;
  body: string;
  triggerAt: Date;
  tab: ActiveTab;
  targetId?: string;
  subject?: string;
}

const getActiveServiceWorkerRegistration = async (): Promise<ServiceWorkerRegistration | null> => {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    const existing = await navigator.serviceWorker.getRegistration();
    if (existing && (existing.active || existing.waiting || existing.installing)) {
      return existing;
    }
    const readyReg = await Promise.race<ServiceWorkerRegistration | null>([
      navigator.serviceWorker.ready,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 800)),
    ]);
    return readyReg;
  } catch {
    return null;
  }
};

export const NotificationService = {
  // Check permission status
  getPermissionStatus: async (): Promise<'granted' | 'denied' | 'prompt'> => {
    try {
      if (Capacitor.isNativePlatform()) {
        const status = await LocalNotifications.checkPermissions();
        if (status.display === 'granted') return 'granted';
        if (status.display === 'denied') return 'denied';
        return 'prompt';
      }

      if (typeof window !== 'undefined' && 'Notification' in window) {
        if (Notification.permission === 'granted') return 'granted';
        if (Notification.permission === 'denied') return 'denied';
        return 'prompt';
      }
      return 'denied';
    } catch {
      return 'prompt';
    }
  },

  // Request native phone / web notification permissions
  requestPermission: async (): Promise<boolean> => {
    try {
      // 1. Native Android / iOS Capacitor app
      if (Capacitor.isNativePlatform()) {
        const current = await LocalNotifications.checkPermissions();
        if (current.display === 'granted') {
          await NotificationService.setupNativeChannel();
          return true;
        }
        const res = await LocalNotifications.requestPermissions();
        if (res.display === 'granted') {
          await NotificationService.setupNativeChannel();
          return true;
        }
        return false;
      }

      // 2. Mobile Web / PWA / Desktop Browser
      if (typeof window !== 'undefined' && 'Notification' in window) {
        if (Notification.permission === 'granted') {
          return true;
        }
        if (Notification.permission !== 'denied') {
          const perm = await Notification.requestPermission();
          return perm === 'granted';
        }
      }
      return false;
    } catch (err) {
      console.warn('Error requesting notification permission:', err);
      return false;
    }
  },

  // Setup Android notification channel for high-priority notification center display
  setupNativeChannel: async () => {
    try {
      if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') {
        await LocalNotifications.createChannel({
          id: 'school_reminders',
          name: 'Nhắc nhở học tập & Lịch biểu',
          description: 'Thông báo nhắc lịch học thêm, lịch thi, bài tập và thời khóa biểu',
          importance: 5, // High importance (heads-up popup + notification shade)
          visibility: 1, // Public on lock screen
          vibration: true,
        });
      }
    } catch (e) {
      console.warn('Failed to setup native notification channel', e);
    }
  },

  // Show immediate system notification onto phone/tablet notification center
  sendSystemNotification: async (
    title: string,
    body: string = '',
    options?: SystemNotificationOptions
  ): Promise<boolean> => {
    try {
      const shouldPlaySound = options?.playSound !== false;
      if (shouldPlaySound) {
        NotificationService.playBellSound();
      }

      const extraData = {
        url: options?.url || '/',
        tab: options?.tab,
        targetId: options?.targetId,
        subject: options?.subject,
      };

      // Path A: Native Android / iOS via Capacitor
      if (Capacitor.isNativePlatform()) {
        const perm = await LocalNotifications.checkPermissions();
        if (perm.display !== 'granted') {
          return false;
        }
        await NotificationService.setupNativeChannel();
        const notifId =
          options?.id || Math.floor(10000 + Math.random() * 89000);
        await LocalNotifications.schedule({
          notifications: [
            {
              id: notifId,
              title,
              body,
              largeBody: body,
              channelId: 'school_reminders',
              foreground: true,
              autoCancel: true,
              isExactNotification: false,
              extra: extraData,
            },
          ],
        });
        return true;
      }

      // Path B: Web / Mobile Browser / Tablet / PWA
      if (typeof window !== 'undefined' && 'Notification' in window) {
        if (Notification.permission !== 'granted') {
          return false;
        }

        const notifOptions: NotificationOptions & { vibrate?: number[]; renotify?: boolean } = {
          body,
          icon: '/icon-notification.svg',
          badge: '/icon-notification.svg',
          tag: options?.tag || 'school-alert',
          renotify: true,
          vibrate: shouldPlaySound ? [200, 100, 200] : undefined,
          data: extraData,
        };

        // On Android Chrome & mobile browsers, ServiceWorker registration is required for the notification shade
        const reg = await getActiveServiceWorkerRegistration();
        if (reg && typeof reg.showNotification === 'function') {
          try {
            await reg.showNotification(title, notifOptions);
            return true;
          } catch {
            // Fall through to standard Notification constructor
          }
        }

        // Standard Notification constructor fallback (Desktop & supported WebViews)
        try {
          const notif = new Notification(title, {
            body,
            icon: '/icon-notification.svg',
            badge: '/icon-notification.svg',
            tag: options?.tag || 'school-alert',
            data: extraData,
          });
          notif.onclick = () => {
            window.focus();
            window.dispatchEvent(
              new CustomEvent('app-notification-click', { detail: extraData })
            );
            notif.close();
          };
          return true;
        } catch {
          return false;
        }
      }

      return false;
    } catch (err) {
      console.warn('Could not display system notification', err);
      return false;
    }
  },

  // Schedule future OS notifications on Native Android / iOS so reminders still pop up when app is closed
  syncNativeScheduledNotifications: async (
    items: ScheduledReminderPayload[]
  ): Promise<void> => {
    if (!Capacitor.isNativePlatform()) return;
    try {
      const perm = await LocalNotifications.checkPermissions();
      if (perm.display !== 'granted') return;

      await NotificationService.setupNativeChannel();

      // Cancel previously scheduled reminder IDs (>= 100000) without wiping immediate notifications
      try {
        const pending = await LocalNotifications.getPending();
        const toCancel = (pending.notifications || [])
          .filter((n) => n.id >= 100000)
          .map((n) => ({ id: n.id }));
        if (toCancel.length > 0) {
          await LocalNotifications.cancel({ notifications: toCancel });
        }
      } catch (cancelErr) {
        console.warn('Could not clear previous scheduled notifications:', cancelErr);
      }

      const now = Date.now();
      const futureItems = items
        .filter((item) => item.triggerAt.getTime() > now + 5000)
        .slice(0, 45);

      if (futureItems.length === 0) return;

      let canUseExact = false;
      if (Capacitor.getPlatform() === 'android') {
        try {
          const exactStatus = await LocalNotifications.checkExactNotificationSetting();
          canUseExact = exactStatus.exact_alarm === 'granted';
        } catch {
          canUseExact = false;
        }
      }

      const notifications: LocalNotificationSchema[] = futureItems.map((item) => ({
        id: item.numericId,
        title: item.title,
        body: item.body,
        largeBody: item.body,
        channelId: 'school_reminders',
        foreground: true,
        autoCancel: true,
        isExactNotification: canUseExact,
        schedule: {
          at: item.triggerAt,
          allowWhileIdle: true,
        },
        extra: {
          tab: item.tab,
          targetId: item.targetId,
          subject: item.subject,
          url: '/',
        },
      }));

      await LocalNotifications.schedule({ notifications });
    } catch (err) {
      console.warn('Failed to schedule native OS reminders:', err);
    }
  },

  // Listen for notification taps on Mobile/Tablet (both Native Capacitor and Web SW)
  registerNotificationTapHandler: (
    onTap: (payload: { tab?: ActiveTab; targetId?: string; subject?: string }) => void
  ): (() => void) => {
    let cleanedUp = false;
    let nativeHandle: { remove: () => void } | null = null;

    if (Capacitor.isNativePlatform()) {
      LocalNotifications.addListener('localNotificationActionPerformed', (event) => {
        const extra = event.notification?.extra;
        if (extra && (extra.tab || extra.targetId || extra.subject)) {
          onTap({
            tab: extra.tab,
            targetId: extra.targetId,
            subject: extra.subject,
          });
        }
      })
        .then((handle) => {
          if (cleanedUp) {
            handle.remove();
          } else {
            nativeHandle = handle;
          }
        })
        .catch(() => {});
    }

    const swMessageHandler = (event: MessageEvent) => {
      if (event.data?.type === 'NOTIFICATION_CLICK' && event.data?.data) {
        const data = event.data.data;
        if (data.tab || data.targetId || data.subject) {
          onTap({
            tab: data.tab,
            targetId: data.targetId,
            subject: data.subject,
          });
        }
      }
    };

    const customClickHandler = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (detail && (detail.tab || detail.targetId || detail.subject)) {
        onTap({
          tab: detail.tab,
          targetId: detail.targetId,
          subject: detail.subject,
        });
      }
    };

    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', swMessageHandler);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('app-notification-click', customClickHandler);
    }

    return () => {
      cleanedUp = true;
      if (nativeHandle) {
        nativeHandle.remove();
      }
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', swMessageHandler);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('app-notification-click', customClickHandler);
      }
    };
  },

  // Send test notification to verify phone/tablet notification center
  testPhoneNotification: async (): Promise<boolean> => {
    const granted = await NotificationService.requestPermission();
    if (!granted) return false;

    return await NotificationService.sendSystemNotification(
      '🔔 Quản lý Thời gian biểu',
      'Thông báo đã kết nối thành công! Lịch học thêm, Lịch thi và Bài tập sẽ tự động popup lên thanh thông báo khi đến giờ nhắc.',
      { tag: 'test-notification' }
    );
  },

  // Convenient notify helper
  notify: (title: string, body?: string) => {
    NotificationService.sendSystemNotification(title, body);
  },

  // Vibrate mobile device if supported
  vibrate: (pattern: number | number[] = [200, 100, 200]) => {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(pattern);
      } catch (err) {
        console.warn('Vibration API not permitted or available', err);
      }
    }
  },

  // Synthesize a pleasant, crisp bell reminder chime using Web Audio API
  playBellSound: () => {
    if (typeof window === 'undefined') return;
    try {
      NotificationService.vibrate();
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;

      const osc1 = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      const gain = ctx.createGain();

      osc1.type = 'sine';
      osc1.frequency.setValueAtTime(587.33, now); // D5
      osc1.frequency.exponentialRampToValueAtTime(880.0, now + 0.1); // A5

      osc2.type = 'triangle';
      osc2.frequency.setValueAtTime(880.0, now); // A5
      osc2.frequency.exponentialRampToValueAtTime(1174.66, now + 0.1); // D6

      gain.gain.setValueAtTime(0.3, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 1.2);

      osc1.connect(gain);
      osc2.connect(gain);
      gain.connect(ctx.destination);

      osc1.start(now);
      osc2.start(now);
      osc1.stop(now + 1.2);
      osc2.stop(now + 1.2);
    } catch (e) {
      console.warn('Web Audio playback error', e);
    }
  },
};
