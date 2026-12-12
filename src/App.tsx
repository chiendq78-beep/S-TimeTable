import React, { useState, useEffect, useRef } from 'react';
import {
  ActiveTab,
  Language,
  ClassScheduleItem,
  ExtraClassItem,
  ExamItem,
  HomeworkItem,
  SubjectGrade,
  SchoolNotice,
  StudentProfile,
  PersonalNotification,
  NotificationPreferences,
  SubjectItem,
} from './types';
import { StorageService } from './services/storage';
import { NotificationService } from './services/notification';
import { syncAllDueNotifications } from './services/notificationSync';
import {
  evaluateAndScheduleReminders,
  getNextReminderDelayMs,
  FiredReminderAlert,
} from './services/reminderScheduler';
import { translations } from './i18n/translations';

// Components
import { Header } from './components/Header';
import { Navigation } from './components/Navigation';
import { ClassScheduleView } from './components/ClassScheduleView';
import { ExtraClassView } from './components/ExtraClassView';
import { ExamScheduleView } from './components/ExamScheduleView';
import { HomeworkView } from './components/HomeworkView';
import { GradebookView } from './components/GradebookView';
import { NoticesView } from './components/NoticesView';
import { StudentProfileView } from './components/StudentProfileView';
import { SystemSettingsView } from './components/SystemSettingsView';
import { NotificationCenterView } from './components/NotificationCenterView';
import { NotificationManagementView } from './components/NotificationManagementView';
import { SubjectsManagementView } from './components/SubjectsManagementView';
import { ClassManagementView } from './components/ClassManagementView';
import { WifiOff, CheckCircle2, AlertCircle, BellRing, Bell, X, ArrowRight } from 'lucide-react';
import { App as CapApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { useMobileSwipe } from './hooks/useMobileSwipe';
import { GestureFeedbackIndicator } from './components/GestureFeedbackIndicator';
import {
  hasOpenModal,
  closeTopModal,
  isModalHistoryCleaning,
} from './hooks/useSwipeToCloseModal';

export default function App() {
  // Application State
  const [lang, setLang] = useState<Language>(() => StorageService.getLanguage());
  const [theme, setTheme] = useState<'light' | 'dark'>(() => StorageService.getTheme());
  const [activeTab, setActiveTab] = useState<ActiveTab>('timetable');
  const [isOnline, setIsOnline] = useState<boolean>(navigator.onLine);

  // Core Data Collections
  const [profile, setProfile] = useState<StudentProfile>(() => StorageService.getStudentProfile());
  const [classSchedule, setClassSchedule] = useState<ClassScheduleItem[]>(() => StorageService.getClassSchedule());
  const [extraClasses, setExtraClasses] = useState<ExtraClassItem[]>(() => StorageService.getExtraClasses());
  const [exams, setExams] = useState<ExamItem[]>(() => StorageService.getExams());
  const [homework, setHomework] = useState<HomeworkItem[]>(() => StorageService.getHomework());
  const [grades, setGrades] = useState<SubjectGrade[]>(() => StorageService.getGrades());
  const [notices, setNotices] = useState<SchoolNotice[]>(() => StorageService.getNotices());
  const [personalNotifications, setPersonalNotifications] = useState<PersonalNotification[]>(() =>
    StorageService.getPersonalNotifications()
  );
  const [notificationPreferences, setNotificationPreferences] = useState<NotificationPreferences>(() =>
    StorageService.getNotificationPreferences()
  );
  const [subjects, setSubjects] = useState<SubjectItem[]>(() => StorageService.getSubjects());

  const [toastMessage, setToastMessage] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  const [activeReminderBanner, setActiveReminderBanner] = useState<FiredReminderAlert | null>(null);
  const [showPermissionPrompt, setShowPermissionPrompt] = useState<boolean>(false);
  const reminderBannerTimerRef = useRef<number | null>(null);

  // Vertical Sidebar Navigation State
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState<boolean>(() => {
    return localStorage.getItem('school_sidebar_collapsed') === 'true';
  });
  const [isMobileDrawerOpen, setIsMobileDrawerOpen] = useState<boolean>(false);

  // Navigation history across top-level views
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;

  const isDrawerOpenRef = useRef(isMobileDrawerOpen);
  isDrawerOpenRef.current = isMobileDrawerOpen;

  const [targetDetailId, setTargetDetailId] = useState<{
    tab: ActiveTab;
    id?: string;
    subject?: string;
  } | null>(null);

  const handleNavigateTab = (newTab: ActiveTab, targetId?: string, subject?: string) => {
    setActiveTab(newTab);
    if (targetId || subject) {
      setTargetDetailId({ tab: newTab, id: targetId, subject });
    } else {
      setTargetDetailId(null);
    }
  };

  // Mobile edge-swipe gesture listener for back navigation
  const { feedback } = useMobileSwipe({
    activeTab,
    tabHistory: [],
    onNavigateTab: handleNavigateTab,
    onPopHistory: () => null,
    isMobileDrawerOpen,
    onCloseMobileDrawer: () => setIsMobileDrawerOpen(false),
    lang,
  });

  // 3-Tier Back button & gesture management for root navigation:
  // - Tier 1: If any modal/form is open: close modal and stay on current tab/page.
  // - Tier 1b: If mobile drawer is open: close drawer.
  // - Tier 2: If on a secondary tab (e.g. homework, exams, extra_class, system): back returns to root menu ('timetable').
  // - Tier 3: If already on root menu ('timetable'): back exits/closes the app via CapApp.exitApp().
  useEffect(() => {
    let isCleanedUp = false;
    let listenerHandle: { remove: () => void } | null = null;

    if (typeof window !== 'undefined' && Capacitor.isNativePlatform()) {
      CapApp.addListener('backButton', () => {
        // Tier 1: Check if any modal is active
        if (hasOpenModal()) {
          closeTopModal();
          return;
        }

        // Tier 1b: Mobile navigation drawer
        if (isDrawerOpenRef.current) {
          setIsMobileDrawerOpen(false);
          return;
        }

        // Tier 2: Secondary tab -> return to root menu ('timetable')
        if (activeTabRef.current !== 'timetable') {
          setActiveTab('timetable');
          return;
        }

        // Tier 3: On root menu: exit application
        CapApp.exitApp();
      })
        .then((handle) => {
          if (isCleanedUp) {
            handle.remove();
          } else {
            listenerHandle = handle;
          }
        })
        .catch(() => {});
    }

    return () => {
      isCleanedUp = true;
      if (listenerHandle) {
        listenerHandle.remove();
      }
    };
  }, []);

  // Web / PWA popstate history handling:
  useEffect(() => {
    // Push history state whenever switching away from root 'timetable'
    if (activeTab !== 'timetable') {
      try {
        window.history.pushState({ tab: activeTab }, '');
      } catch {
        // ignore
      }
    }

    const handlePopState = (e: PopStateEvent) => {
      // 0. If modal cleanup triggered this popstate, ignore it completely
      if (isModalHistoryCleaning()) {
        return;
      }

      // 1. Tier 1: If any modal is active when Back was pressed, close it and stay on current tab
      if (hasOpenModal()) {
        closeTopModal();
        return;
      }

      // 2. Tier 1b: If mobile drawer is open, close it
      if (isDrawerOpenRef.current) {
        setIsMobileDrawerOpen(false);
        return;
      }

      // 3. If popped state belongs to the current tab, stay here
      if (e.state?.tab && e.state.tab === activeTabRef.current) {
        return;
      }

      // 4. If popped state specifies another tab, switch to it
      if (e.state?.tab) {
        setActiveTab(e.state.tab);
        return;
      }

      // 5. Tier 2: Secondary tab -> return to root menu ('timetable')
      if (activeTabRef.current !== 'timetable') {
        setActiveTab('timetable');
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, [activeTab]);

  const handleToggleSidebar = () => {
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      setIsMobileDrawerOpen((prev) => !prev);
    } else {
      setIsSidebarCollapsed((prev) => {
        const next = !prev;
        localStorage.setItem('school_sidebar_collapsed', String(next));
        return next;
      });
    }
  };

  const t = translations[lang];

  // Show Toast Helper
  const showToast = (text: string, type: 'success' | 'error' = 'success') => {
    setToastMessage({ text, type });
    setTimeout(() => {
      setToastMessage(null);
    }, 3500);
  };

  // Sync theme with DOM
  useEffect(() => {
    if (theme === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
    StorageService.saveTheme(theme);
  }, [theme]);

  // Persist language change
  useEffect(() => {
    StorageService.saveLanguage(lang);
  }, [lang]);

  // Keep latest state refs for background scheduler & tap listeners
  const personalNotificationsRef = useRef(personalNotifications);
  personalNotificationsRef.current = personalNotifications;
  const handleNavigateTabRef = useRef(handleNavigateTab);
  handleNavigateTabRef.current = handleNavigateTab;

  // Network offline/online listener & initial permission check
  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    const initNotificationPermissions = async () => {
      await NotificationService.requestPermission();
      const status = await NotificationService.getPermissionStatus();
      const pushWanted = notificationPreferences.channels?.push !== false;
      const dismissed =
        typeof sessionStorage !== 'undefined' &&
        sessionStorage.getItem('dismissed_notif_prompt') === '1';

      if (
        !Capacitor.isNativePlatform() &&
        typeof window !== 'undefined' &&
        'Notification' in window &&
        pushWanted &&
        status === 'prompt' &&
        !dismissed
      ) {
        setShowPermissionPrompt(true);
      }
    };
    initNotificationPermissions();

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Register device notification tap handler (Android/iOS Capacitor + Web ServiceWorker)
  useEffect(() => {
    const unsubscribe = NotificationService.registerNotificationTapHandler((payload) => {
      const destTab: ActiveTab = payload.tab || 'notifications';
      handleNavigateTabRef.current(destTab, payload.targetId, payload.subject);
      setActiveReminderBanner(null);
    });
    return unsubscribe;
  }, []);

  // Synchronize due notifications on startup for homework, exams, and extra classes
  useEffect(() => {
    const synced = syncAllDueNotifications(homework, exams, extraClasses, personalNotifications);
    setPersonalNotifications(synced);
    StorageService.savePersonalNotifications(synced);
  }, []);

  // Real-time reminder scheduler: pops due Extra Classes, Exams, Homework & Timetable onto device notification bar
  useEffect(() => {
    let isCancelled = false;
    let exactTimeoutId: number | null = null;
    let isEvaluating = false;

    const mergeFiredAlertsIntoNotifications = (alerts: FiredReminderAlert[]) => {
      if (alerts.length === 0) return;

      const currentList = [...personalNotificationsRef.current];
      alerts.forEach((alert) => {
        const expectedId =
          alert.category === 'homework'
            ? `notif-hw-${alert.targetId}`
            : alert.category === 'exam'
              ? `notif-exam-${alert.targetId}`
              : alert.category === 'extra_class'
                ? `notif-extra-${alert.targetId}`
                : `notif-timetable-${alert.targetId || alert.key}`;

        const mappedType: PersonalNotification['type'] =
          alert.category === 'timetable' ? 'reminder' : alert.category;

        const existingIndex = currentList.findIndex(
          (n) =>
            n.id === expectedId ||
            (alert.targetId && n.targetId === alert.targetId && n.type === mappedType)
        );

        const timeLabel = lang === 'vi' ? 'Vừa nhắc' : 'Just now';

        if (existingIndex >= 0) {
          const updatedItem: PersonalNotification = {
            ...currentList[existingIndex],
            title: alert.title,
            message: alert.body,
            createdAt: timeLabel,
            isRead: false,
          };
          currentList.splice(existingIndex, 1);
          currentList.unshift(updatedItem);
        } else {
          currentList.unshift({
            id: expectedId,
            type: mappedType,
            title: alert.title,
            message: alert.body,
            createdAt: timeLabel,
            isRead: false,
            targetId: alert.targetId,
            meta: {
              subject: alert.subject,
              targetId: alert.targetId,
              dueStatus: 'today',
            },
          });
        }
      });

      setPersonalNotifications(currentList);
      StorageService.savePersonalNotifications(currentList);
    };

    const scheduleNextExactCheck = () => {
      if (exactTimeoutId !== null) {
        window.clearTimeout(exactTimeoutId);
        exactTimeoutId = null;
      }
      const nextDelay = getNextReminderDelayMs({
        extraClasses,
        exams,
        homework,
        classSchedule,
        preferences: notificationPreferences,
      });
      if (nextDelay !== null && !isCancelled) {
        // Clamp single setTimeout to 1 hour max (browser timer safety); 30s polling & wake-up handle longer spans
        const safeDelay = Math.min(nextDelay, 60 * 60 * 1000);
        exactTimeoutId = window.setTimeout(() => {
          runEvaluation();
        }, safeDelay);
      }
    };

    const runEvaluation = async () => {
      if (isCancelled || isEvaluating) return;
      isEvaluating = true;
      try {
        const newlyFired = await evaluateAndScheduleReminders({
          extraClasses,
          exams,
          homework,
          classSchedule,
          preferences: notificationPreferences,
        });

        if (!isCancelled && newlyFired.length > 0) {
          mergeFiredAlertsIntoNotifications(newlyFired);

          if (notificationPreferences.channels?.inApp !== false) {
            setActiveReminderBanner(newlyFired[0]);
            if (reminderBannerTimerRef.current !== null) {
              window.clearTimeout(reminderBannerTimerRef.current);
            }
            reminderBannerTimerRef.current = window.setTimeout(() => {
              setActiveReminderBanner(null);
            }, 10000);
          }
        }
      } finally {
        isEvaluating = false;
        if (!isCancelled) {
          scheduleNextExactCheck();
        }
      }
    };

    runEvaluation();

    const intervalId = window.setInterval(() => {
      runEvaluation();
    }, 30000);

    const handleWakeUp = () => {
      if (document.visibilityState === 'visible') {
        runEvaluation();
      }
    };
    document.addEventListener('visibilitychange', handleWakeUp);
    window.addEventListener('focus', handleWakeUp);

    return () => {
      isCancelled = true;
      if (exactTimeoutId !== null) {
        window.clearTimeout(exactTimeoutId);
      }
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleWakeUp);
      window.removeEventListener('focus', handleWakeUp);
    };
  }, [extraClasses, exams, homework, classSchedule, notificationPreferences, lang]);

  const handleEnableDeviceNotifications = async () => {
    const granted = await NotificationService.requestPermission();
    setShowPermissionPrompt(false);
    if (granted) {
      showToast(
        lang === 'vi'
          ? 'Đã bật thông báo nhắc lịch trên thiết bị!'
          : 'Device schedule reminders enabled!'
      );
      const newlyFired = await evaluateAndScheduleReminders({
        extraClasses,
        exams,
        homework,
        classSchedule,
        preferences: notificationPreferences,
      });
      if (newlyFired.length > 0 && notificationPreferences.channels?.inApp !== false) {
        setActiveReminderBanner(newlyFired[0]);
      }
    } else {
      showToast(
        lang === 'vi'
          ? 'Trình duyệt chưa cấp quyền thông báo. Vui lòng bật trong Cài đặt.'
          : 'Notification permission was not granted.',
        'error'
      );
    }
  };

  const handleDismissPermissionPrompt = () => {
    setShowPermissionPrompt(false);
    try {
      sessionStorage.setItem('dismissed_notif_prompt', '1');
    } catch {
      // ignore
    }
  };

  // Save Handlers with offline StorageService
  const handleSaveProfile = (newProfile: StudentProfile) => {
    setProfile(newProfile);
    StorageService.saveStudentProfile(newProfile);
    showToast(lang === 'vi' ? 'Đã lưu hồ sơ học sinh' : 'Student profile saved');
  };

  const handleSaveClassSchedule = (newSchedule: ClassScheduleItem[]) => {
    setClassSchedule(newSchedule);
    StorageService.saveClassSchedule(newSchedule);
  };

  const handleSaveExtraClasses = (newClasses: ExtraClassItem[]) => {
    setExtraClasses(newClasses);
    StorageService.saveExtraClasses(newClasses);
    const synced = syncAllDueNotifications(homework, exams, newClasses, personalNotifications);
    setPersonalNotifications(synced);
    StorageService.savePersonalNotifications(synced);
  };

  const handleSaveExams = (newExams: ExamItem[]) => {
    setExams(newExams);
    StorageService.saveExams(newExams);
    const synced = syncAllDueNotifications(homework, newExams, extraClasses, personalNotifications);
    setPersonalNotifications(synced);
    StorageService.savePersonalNotifications(synced);
  };

  const handleSaveHomework = (newHomework: HomeworkItem[]) => {
    setHomework(newHomework);
    StorageService.saveHomework(newHomework);
    const synced = syncAllDueNotifications(newHomework, exams, extraClasses, personalNotifications);
    setPersonalNotifications(synced);
    StorageService.savePersonalNotifications(synced);
  };

  const handleSaveGrades = (newGrades: SubjectGrade[]) => {
    setGrades(newGrades);
    StorageService.saveGrades(newGrades);
  };

  const handleSaveNotices = (newNotices: SchoolNotice[]) => {
    setNotices(newNotices);
    StorageService.saveNotices(newNotices);
  };

  const handleSavePersonalNotifications = (items: PersonalNotification[]) => {
    setPersonalNotifications(items);
    StorageService.savePersonalNotifications(items);
  };

  const handleSaveNotificationPreferences = (prefs: NotificationPreferences) => {
    setNotificationPreferences(prefs);
    StorageService.saveNotificationPreferences(prefs);
  };

  const handleSaveSubjects = (newSubjects: SubjectItem[]) => {
    setSubjects(newSubjects);
    StorageService.saveSubjects(newSubjects);
  };

  // Badges
  const pendingHomeworkCount = homework.filter((h) => h.status !== 'completed').length;
  const unreadNoticesCount = notices.filter((n) => !n.isRead).length;
  const unreadPersonalNotificationsCount = personalNotifications.filter(
    (n) => !n.isRead && (n.type === 'homework' || n.type === 'exam' || n.type === 'extra_class' || n.type === 'reminder')
  ).length;

  return (
    <div className="min-h-screen bg-white dark:bg-[#1a120e] text-[#2c1810] dark:text-[#faf2ea] flex flex-col font-sans transition-colors">
      {/* Offline Status Warning Bar */}
      {!isOnline && (
        <div className="bg-amber-600 text-white px-4 py-2 text-xs font-semibold flex items-center justify-center gap-2 shadow-xs z-30">
          <WifiOff className="w-4 h-4 shrink-0" />
          <span>{t.common.offlineNotice}</span>
        </div>
      )}

      {/* Toast Notification */}
      {toastMessage && (
        <div className="fixed top-20 right-4 z-50 animate-in fade-in slide-in-from-top-3">
          <div
            className={`flex items-center gap-2 px-4 py-2.5 rounded-2xl shadow-xl text-xs font-bold border ${
              toastMessage.type === 'success'
                ? 'bg-emerald-600 text-white border-emerald-500'
                : 'bg-rose-600 text-white border-rose-500'
            }`}
          >
            {toastMessage.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{toastMessage.text}</span>
          </div>
        </div>
      )}

      {/* 1-Tap Mobile/Tablet Device Notification Permission Banner */}
      {showPermissionPrompt && (
        <div className="bg-amber-50 dark:bg-amber-950/60 border-b border-amber-200 dark:border-amber-800/80 px-3 sm:px-6 py-2.5 z-30">
          <div className="max-w-6xl mx-auto flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-xl bg-amber-100 dark:bg-amber-900/60 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
                <Bell className="w-4 h-4" />
              </div>
              <p className="text-xs font-semibold text-amber-950 dark:text-amber-100 leading-snug">
                {lang === 'vi'
                  ? 'Cho phép bật thông báo thiết bị để tự động nhắc Lịch học thêm, Lịch thi và Bài tập khi đến giờ.'
                  : 'Enable device notifications to automatically pop up reminders for classes, exams, and homework.'}
              </p>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleEnableDeviceNotifications}
                className="px-3 py-1.5 rounded-xl text-xs font-bold bg-[#5b3823] hover:bg-[#472b1b] text-white shadow-xs transition-colors cursor-pointer whitespace-nowrap"
              >
                {lang === 'vi' ? 'Bật ngay' : 'Enable'}
              </button>
              <button
                type="button"
                onClick={handleDismissPermissionPrompt}
                aria-label={lang === 'vi' ? 'Đóng' : 'Dismiss'}
                className="p-1.5 rounded-lg text-amber-800/70 dark:text-amber-300/70 hover:bg-amber-200/50 dark:hover:bg-amber-900/50 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Active In-App Reminder Popup Banner */}
      {activeReminderBanner && (
        <div className="fixed top-16 sm:top-20 left-3 right-3 sm:left-auto sm:right-4 sm:w-96 z-40 animate-in fade-in slide-in-from-top-3">
          <div
            onClick={() => {
              handleNavigateTab(
                activeReminderBanner.tab,
                activeReminderBanner.targetId,
                activeReminderBanner.subject
              );
              setActiveReminderBanner(null);
            }}
            className="bg-white dark:bg-gray-900 border-2 border-[#5b3823] dark:border-[#d7b89f] rounded-2xl p-3.5 shadow-2xl flex items-start gap-3 cursor-pointer hover:bg-[#fbf9f6] dark:hover:bg-gray-800 transition-colors"
          >
            <div className="w-10 h-10 rounded-xl bg-[#5b3823] text-white flex items-center justify-center shrink-0 shadow-xs">
              <BellRing className="w-5 h-5 animate-bounce" />
            </div>
            <div className="grow min-w-0 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-black uppercase tracking-wider text-[#5b3823] dark:text-[#d7b89f]">
                  {lang === 'vi' ? 'Đến giờ nhắc lịch' : 'Scheduled Reminder'}
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setActiveReminderBanner(null);
                  }}
                  aria-label={lang === 'vi' ? 'Đóng' : 'Close'}
                  className="p-1 -m-1 rounded-lg text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <h4 className="text-xs sm:text-sm font-bold text-gray-900 dark:text-white leading-snug">
                {activeReminderBanner.title}
              </h4>
              <p className="text-xs text-gray-700 dark:text-gray-300 leading-relaxed line-clamp-3">
                {activeReminderBanner.body}
              </p>
              <div className="pt-0.5 flex items-center gap-1 text-[11px] font-bold text-[#5b3823] dark:text-[#d7b89f]">
                <span>{lang === 'vi' ? 'Chạm để xem chi tiết' : 'Tap to view details'}</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </div>
            </div>
          </div>
        </div>
      )}


      {/* Main Application Container */}
      <div className="grow flex flex-col w-full">
        {/* Header */}
        <Header
          lang={lang}
          onLanguageChange={setLang}
          theme={theme}
          onThemeToggle={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          onToggleTheme={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
          onToggleSidebar={handleToggleSidebar}
          onNavigateNotifications={() => handleNavigateTab('notifications')}
          unreadNotificationsCount={unreadPersonalNotificationsCount}
        />

        {/* Main Content Body with Left Vertical Sidebar & Right Main Views */}
        <div className="grow flex flex-row min-h-0 relative w-full overflow-hidden">
          {/* Vertical Menu Dọc */}
          <Navigation
            activeTab={activeTab}
            onSelectTab={handleNavigateTab}
            lang={lang}
            pendingHomeworkCount={pendingHomeworkCount}
            unreadNoticesCount={unreadNoticesCount}
            unreadPersonalNotificationsCount={unreadPersonalNotificationsCount}
            isMobileDevice={false}
            profile={profile}
            isCollapsed={isSidebarCollapsed}
            onToggleCollapse={() => {
              setIsSidebarCollapsed((prev) => {
                const next = !prev;
                localStorage.setItem('school_sidebar_collapsed', String(next));
                return next;
              });
            }}
            isMobileOpen={isMobileDrawerOpen}
            onCloseMobile={() => setIsMobileDrawerOpen(false)}
          />

          {/* Main View Area */}
          <main className="grow min-w-0 w-full overflow-y-auto px-2 sm:px-6 py-3.5 sm:py-5 pb-20 md:pb-12 transition-all bg-[#fbf9f6] dark:bg-[#1a120e]">
          {activeTab === 'timetable' && (
            <ClassScheduleView
              schedule={classSchedule}
              onSaveSchedule={handleSaveClassSchedule}
              lang={lang}
              onShowToast={(msg) => showToast(msg)}
              subjects={subjects}
            />
          )}

          {activeTab === 'extra_class' && (
            <ExtraClassView
              extraClasses={extraClasses}
              onSaveExtraClasses={handleSaveExtraClasses}
              lang={lang}
              openDetailId={targetDetailId?.tab === 'extra_class' ? targetDetailId.id : undefined}
              openDetailSubject={targetDetailId?.tab === 'extra_class' ? targetDetailId.subject : undefined}
              onClearOpenDetailId={() => setTargetDetailId(null)}
              subjects={subjects}
            />
          )}

          {activeTab === 'exams' && (
            <ExamScheduleView
              exams={exams}
              onSaveExams={handleSaveExams}
              lang={lang}
              openDetailId={targetDetailId?.tab === 'exams' ? targetDetailId.id : undefined}
              openDetailSubject={targetDetailId?.tab === 'exams' ? targetDetailId.subject : undefined}
              onClearOpenDetailId={() => setTargetDetailId(null)}
              subjects={subjects}
            />
          )}

          {activeTab === 'homework' && (
            <HomeworkView
              homeworkList={homework}
              onSaveHomework={handleSaveHomework}
              lang={lang}
              openDetailId={targetDetailId?.tab === 'homework' ? targetDetailId.id : undefined}
              openDetailSubject={targetDetailId?.tab === 'homework' ? targetDetailId.subject : undefined}
              onClearOpenDetailId={() => setTargetDetailId(null)}
              subjects={subjects}
            />
          )}

          {activeTab === 'grades' && (
            <GradebookView
              grades={grades}
              onSaveGrades={handleSaveGrades}
              lang={lang}
              profile={profile}
              subjects={subjects}
              onShowToast={(msg) => showToast(msg)}
            />
          )}

          {activeTab === 'notices' && (
            <NoticesView
              notices={notices}
              onSaveNotices={handleSaveNotices}
              lang={lang}
            />
          )}

          {activeTab === 'profile' && (
            <StudentProfileView
              profile={profile}
              onSaveProfile={handleSaveProfile}
              lang={lang}
            />
          )}

          {activeTab === 'system' && (
            <SystemSettingsView
              theme={theme}
              onThemeChange={(newTheme) => {
                setTheme(newTheme);
                showToast(
                  lang === 'vi'
                    ? (newTheme === 'dark' ? 'Đã chuyển sang Giao diện Tối' : 'Đã chuyển sang Giao diện Sáng')
                    : (newTheme === 'dark' ? 'Switched to Dark Mode' : 'Switched to Light Mode')
                );
              }}
              lang={lang}
              onLanguageChange={setLang}
              onNavigateNotifications={() => handleNavigateTab('notification_settings')}
              onNavigateSubjects={() => handleNavigateTab('subjects')}
              onNavigateClasses={() => handleNavigateTab('classes')}
              onSyncTimetables={() => {
                setClassSchedule(StorageService.getClassSchedule());
              }}
              onShowToast={(msg) => showToast(msg)}
              onResetData={() => {
                StorageService.resetToSeedData();
                const seedHw = StorageService.getHomework();
                const seedEx = StorageService.getExams();
                const seedEc = StorageService.getExtraClasses();
                setClassSchedule(StorageService.getClassSchedule());
                setExtraClasses(seedEc);
                setExams(seedEx);
                setHomework(seedHw);
                setGrades(StorageService.getGrades());
                setNotices(StorageService.getNotices());
                setProfile(StorageService.getStudentProfile());
                setSubjects(StorageService.getSubjects());
                const synced = syncAllDueNotifications(seedHw, seedEx, seedEc, StorageService.getPersonalNotifications());
                setPersonalNotifications(synced);
                StorageService.savePersonalNotifications(synced);
                setNotificationPreferences(StorageService.getNotificationPreferences());
                showToast(lang === 'vi' ? 'Đã khôi phục dữ liệu mẫu ban đầu' : 'Restored default sample data');
              }}
            />
          )}

          {activeTab === 'classes' && (
            <ClassManagementView
              lang={lang}
              onSyncTimetables={() => {
                setClassSchedule(StorageService.getClassSchedule());
              }}
              onNavigateTimetable={() => handleNavigateTab('timetable')}
              onShowToast={(msg) => showToast(msg)}
            />
          )}

          {activeTab === 'subjects' && (
            <SubjectsManagementView
              subjects={subjects}
              onSaveSubjects={handleSaveSubjects}
              lang={lang}
              onShowToast={(msg) => showToast(msg)}
            />
          )}

          {activeTab === 'notifications' && (
            <NotificationCenterView
              notifications={personalNotifications}
              onSaveNotifications={handleSavePersonalNotifications}
              lang={lang}
              onNavigateTab={(tab, targetId, subject) => handleNavigateTab(tab, targetId, subject)}
              onShowToast={(msg) => showToast(msg)}
            />
          )}

          {activeTab === 'notification_settings' && (
            <NotificationManagementView
              preferences={notificationPreferences}
              onSavePreferences={handleSaveNotificationPreferences}
              lang={lang}
              onNavigateTab={(tab) => handleNavigateTab(tab)}
              onShowToast={(msg) => showToast(msg)}
              unreadCount={personalNotifications.filter((n) => !n.isRead).length}
            />
          )}
        </main>
        </div>
      </div>

      {/* Floating touch gesture feedback pill */}
      <GestureFeedbackIndicator feedback={feedback} />
    </div>
  );
}
