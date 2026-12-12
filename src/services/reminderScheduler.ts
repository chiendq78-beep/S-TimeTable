import {
  ActiveTab,
  ClassScheduleItem,
  ExamItem,
  ExtraClassItem,
  HomeworkItem,
  NotificationPreferences,
} from '../types';
import { NotificationService, ScheduledReminderPayload } from './notification';
import { StorageService } from './storage';

export interface FiredReminderAlert {
  id: string;
  key: string;
  tab: ActiveTab;
  targetId?: string;
  subject?: string;
  title: string;
  body: string;
  category: 'extra_class' | 'exam' | 'homework' | 'timetable';
  firedAt: number;
}

const FIRED_REMINDERS_KEY = 'student_app_fired_reminders_v1';
const PRUNE_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const pad2 = (n: number) => String(n).padStart(2, '0');

const toLocalDateStr = (d: Date): string =>
  `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

const formatDateVN = (dateStr: string): string => {
  const parts = dateStr.split('-');
  return parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : dateStr;
};

// Map JS Date.getDay() (0=Sun..6=Sat) to app dayOfWeek (2=Mon..8=Sun)
const getAppDayOfWeek = (d: Date): number => (d.getDay() === 0 ? 8 : d.getDay() + 1);

const parseTimeOnDate = (date: Date, timeStr: string): Date | null => {
  if (!timeStr) return null;
  const [hh, mm] = timeStr.split(':').map((x) => parseInt(x, 10));
  if (Number.isNaN(hh) || Number.isNaN(mm)) return null;
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), hh, mm, 0, 0);
};

const parseLocalDateTime = (dateStr: string, timeStr: string): Date | null => {
  const parts = (dateStr || '').split('-').map((x) => parseInt(x, 10));
  if (parts.length !== 3 || parts.some(Number.isNaN)) return null;
  const [hh, mm] = (timeStr || '00:00').split(':').map((x) => parseInt(x, 10));
  return new Date(parts[0], parts[1] - 1, parts[2], Number.isNaN(hh) ? 0 : hh, Number.isNaN(mm) ? 0 : mm, 0, 0);
};

// Deterministic positive 32-bit int >= 100000 for Capacitor LocalNotifications
const hashStringToNotificationId = (str: string): number => {
  let hash = 2166136261;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return 100000 + (Math.abs(hash) % 2000000000);
};

const loadFiredMap = (): Record<string, number> => {
  try {
    const raw = localStorage.getItem(FIRED_REMINDERS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const now = Date.now();
    const cleaned: Record<string, number> = {};
    Object.entries(parsed).forEach(([k, v]) => {
      if (typeof v === 'number' && now - v < PRUNE_AGE_MS) {
        cleaned[k] = v;
      }
    });
    return cleaned;
  } catch {
    return {};
  }
};

const saveFiredMap = (map: Record<string, number>) => {
  try {
    localStorage.setItem(FIRED_REMINDERS_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
};

const isWithinQuietHours = (now: Date, prefs: NotificationPreferences): boolean => {
  if (!prefs.quietHours?.enabled) return false;
  const startStr = prefs.quietHours.startTime || '23:00';
  const endStr = prefs.quietHours.endTime || '06:00';
  const [sh, sm] = startStr.split(':').map((x) => parseInt(x, 10));
  const [eh, em] = endStr.split(':').map((x) => parseInt(x, 10));
  if ([sh, sm, eh, em].some(Number.isNaN)) return false;

  const curMins = now.getHours() * 60 + now.getMinutes();
  const startMins = sh * 60 + sm;
  const endMins = eh * 60 + em;

  if (startMins < endMins) {
    return curMins >= startMins && curMins < endMins;
  }
  // Overnight quiet hours e.g. 23:00 -> 06:00
  return curMins >= startMins || curMins < endMins;
};

interface CandidateReminder {
  key: string;
  tab: ActiveTab;
  category: 'extra_class' | 'exam' | 'homework' | 'timetable';
  targetId?: string;
  subject?: string;
  title: string;
  body: string;
  triggerAt: Date;
  validUntil: Date;
}

export const buildUpcomingReminderCandidates = (params: {
  extraClasses: ExtraClassItem[];
  exams: ExamItem[];
  homework: HomeworkItem[];
  classSchedule: ClassScheduleItem[];
  preferences: NotificationPreferences;
  now?: Date;
}): CandidateReminder[] => {
  const { extraClasses, exams, homework, classSchedule, preferences } = params;
  const now = params.now || new Date();
  const candidates: CandidateReminder[] = [];

  if (preferences.channels?.push === false) {
    return candidates;
  }

  const isTimetableEnabled = preferences.categories?.timetable !== false;
  const isExamEnabled = preferences.categories?.exam !== false;
  const isHomeworkEnabled = preferences.categories?.homework !== false;
  const absentSessionIds = StorageService.getExtraClassAbsences();

  // 1. LỊCH HỌC THÊM (Extra Classes) — evaluate today & next 7 days
  if (isTimetableEnabled) {
    for (let dayOffset = 0; dayOffset <= 7; dayOffset++) {
      const targetDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset);
      const dateStr = toLocalDateStr(targetDate);
      const appDow = getAppDayOfWeek(targetDate);

      extraClasses
        .filter((ec) => ec.dayOfWeek === appDow)
        .forEach((ec) => {
          const sessionKey = `${ec.id}_${dateStr}`;
          if (absentSessionIds.includes(sessionKey)) return;

          const startDt = parseTimeOnDate(targetDate, ec.timeStart);
          if (!startDt) return;

          const minsBefore = Math.max(5, Number(ec.reminderMinutesBefore) || 30);
          const triggerAt = new Date(startDt.getTime() - minsBefore * 60_000);
          const validUntil = new Date(startDt.getTime() + 10 * 60_000);

          const minsLeftNow = Math.max(1, Math.round((startDt.getTime() - now.getTime()) / 60_000));
          const displayMins = dayOffset === 0 ? Math.min(minsBefore, minsLeftNow) : minsBefore;
          const timingNote =
            dayOffset === 0 && now.getTime() >= startDt.getTime()
              ? 'Đã đến giờ vào lớp!'
              : `Còn ${displayMins} phút nữa`;

          const classLabel =
            ec.title && ec.title.toLowerCase() !== ec.subject.toLowerCase()
              ? `${ec.subject} (${ec.title})`
              : ec.subject;

          candidates.push({
            key: `extra:${ec.id}:${dateStr}:${ec.timeStart}:${minsBefore}`,
            tab: 'extra_class',
            category: 'extra_class',
            targetId: ec.id,
            subject: ec.subject,
            title: `📚 Lịch học thêm: ${ec.subject}`,
            body: `Hôm nay có lịch học thêm ${classLabel} lúc ${ec.timeStart}${ec.location ? ` tại ${ec.location}` : ''} • ${timingNote}.`,
            triggerAt,
            validUntil,
          });
        });
    }

    // 1b. LỊCH HỌC CHÍNH KHÓA (Buổi sáng / Buổi chiều — nhắc 15 phút trước tiết đầu mỗi buổi)
    for (let dayOffset = 0; dayOffset <= 3; dayOffset++) {
      const targetDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset);
      const dateStr = toLocalDateStr(targetDate);
      const appDow = getAppDayOfWeek(targetDate);

      (['morning', 'afternoon'] as const).forEach((session) => {
        const sessionItems = classSchedule
          .filter((p) => p.dayOfWeek === appDow && p.session === session)
          .sort((a, b) => a.period - b.period);

        if (sessionItems.length === 0) return;
        const first = sessionItems[0];
        const startDt = parseTimeOnDate(targetDate, first.timeStart);
        if (!startDt) return;

        const triggerAt = new Date(startDt.getTime() - 15 * 60_000);
        const validUntil = new Date(startDt.getTime() + 5 * 60_000);
        const sessionLabel = session === 'morning' ? 'Buổi sáng' : 'Buổi chiều';

        candidates.push({
          key: `timetable:${session}:${dateStr}:${first.id}:${first.timeStart}`,
          tab: 'timetable',
          category: 'timetable',
          targetId: first.id,
          subject: first.subject,
          title: `🏫 Sắp đến giờ học ${sessionLabel} (${first.timeStart})`,
          body: `Tiết ${first.period}: ${first.subject}${first.room ? ` • ${first.room}` : ''} (tổng ${sessionItems.length} tiết buổi ${session === 'morning' ? 'sáng' : 'chiều'}).`,
          triggerAt,
          validUntil,
        });
      });
    }
  }

  // 2. LỊCH THI (Exams)
  if (isExamEnabled) {
    const advanceDays = Math.max(1, preferences.rules?.examAdvanceDays || 3);

    exams
      .filter((ex) => !ex.isCompleted && ex.examDate)
      .forEach((ex) => {
        const examStart = parseLocalDateTime(ex.examDate, ex.timeStart || '07:30');
        if (!examStart) return;

        // 2a. Advance reminder (e.g. X days before at 08:00 AM)
        const advanceDate = new Date(
          examStart.getFullYear(),
          examStart.getMonth(),
          examStart.getDate() - advanceDays,
          8,
          0,
          0,
          0
        );
        const advanceValidUntil = new Date(
          examStart.getFullYear(),
          examStart.getMonth(),
          examStart.getDate(),
          0,
          0,
          0,
          0
        );

        const daysUntilExam = Math.max(
          1,
          Math.ceil(
            (new Date(examStart.getFullYear(), examStart.getMonth(), examStart.getDate()).getTime() -
              new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) /
              (1000 * 60 * 60 * 24)
          )
        );

        candidates.push({
          key: `exam-adv:${ex.id}:${ex.examDate}:${advanceDays}`,
          tab: 'exams',
          category: 'exam',
          targetId: ex.id,
          subject: ex.subject,
          title: `📝 Sắp thi ${ex.subject}: ${ex.examName}`,
          body: `Còn ${daysUntilExam} ngày nữa (${formatDateVN(ex.examDate)} lúc ${ex.timeStart})${ex.room ? ` tại ${ex.room}` : ''}. Hãy ôn tập sẵn sàng nhé!`,
          triggerAt: advanceDate,
          validUntil: advanceValidUntil,
        });

        // 2b. Same-day exam reminder (60 minutes before exam start)
        const sameDayTrigger = new Date(examStart.getTime() - 60 * 60_000);
        const sameDayValidUntil = new Date(examStart.getTime() + 10 * 60_000);

        candidates.push({
          key: `exam-day:${ex.id}:${ex.examDate}:${ex.timeStart}`,
          tab: 'exams',
          category: 'exam',
          targetId: ex.id,
          subject: ex.subject,
          title: `⏰ Hôm nay thi ${ex.subject} (${ex.timeStart})`,
          body: `${ex.examName} bắt đầu lúc ${ex.timeStart}${ex.room ? ` • ${ex.room}` : ''}${ex.candidateNumber ? ` • ${ex.candidateNumber}` : ''}.`,
          triggerAt: sameDayTrigger,
          validUntil: sameDayValidUntil,
        });
      });
  }

  // 3. BÀI TẬP (Homework)
  if (isHomeworkEnabled) {
    const defaultAdvanceMins = Math.max(15, (preferences.rules?.homeworkAdvanceHours || 12) * 60);

    homework
      .filter((hw) => hw.status !== 'completed' && hw.deadline)
      .forEach((hw) => {
        const deadlineDate = new Date(hw.deadline);
        if (Number.isNaN(deadlineDate.getTime())) return;

        const minsBefore =
          hw.reminderMinutesBefore && hw.reminderMinutesBefore > 0
            ? hw.reminderMinutesBefore
            : defaultAdvanceMins;

        const timeLabel = `${pad2(deadlineDate.getHours())}:${pad2(deadlineDate.getMinutes())}`;
        const dateLabel = `${pad2(deadlineDate.getDate())}/${pad2(deadlineDate.getMonth() + 1)}`;

        // 3a. Pre-deadline reminder
        const preTrigger = new Date(deadlineDate.getTime() - minsBefore * 60_000);
        candidates.push({
          key: `hw-pre:${hw.id}:${hw.deadline}:${minsBefore}`,
          tab: 'homework',
          category: 'homework',
          targetId: hw.id,
          subject: hw.subject,
          title: `📖 Nhắc làm bài tập ${hw.subject}`,
          body: `"${hw.title}" sẽ đến hạn nộp lúc ${timeLabel} (${dateLabel}).`,
          triggerAt: preTrigger,
          validUntil: deadlineDate,
        });

        // 3b. Exact deadline due reminder (valid up to 30 mins after deadline)
        const dueValidUntil = new Date(deadlineDate.getTime() + 30 * 60_000);
        candidates.push({
          key: `hw-due:${hw.id}:${hw.deadline}`,
          tab: 'homework',
          category: 'homework',
          targetId: hw.id,
          subject: hw.subject,
          title: `⚠️ Đến hạn nộp bài tập ${hw.subject}!`,
          body: `"${hw.title}" đã đến hạn nộp lúc ${timeLabel} (${dateLabel}).`,
          triggerAt: deadlineDate,
          validUntil: dueValidUntil,
        });
      });
  }

  return candidates;
};

/**
 * Evaluates due reminders right now, pops them onto the device notification center,
 * and schedules future native OS alarms for Capacitor Android/iOS.
 */
export const evaluateAndScheduleReminders = async (params: {
  extraClasses: ExtraClassItem[];
  exams: ExamItem[];
  homework: HomeworkItem[];
  classSchedule: ClassScheduleItem[];
  preferences: NotificationPreferences;
}): Promise<FiredReminderAlert[]> => {
  const { preferences } = params;
  const now = new Date();
  const nowMs = now.getTime();
  const candidates = buildUpcomingReminderCandidates({ ...params, now });

  // 1. Always sync future native OS notifications (for Capacitor Android/iOS when app is closed)
  const futurePayloads: ScheduledReminderPayload[] = candidates
    .filter((c) => c.triggerAt.getTime() > nowMs + 5000)
    .sort((a, b) => a.triggerAt.getTime() - b.triggerAt.getTime())
    .map((c) => ({
      numericId: hashStringToNotificationId(c.key),
      title: c.title,
      body: c.body,
      triggerAt: c.triggerAt,
      tab: c.tab,
      targetId: c.targetId,
      subject: c.subject,
    }));

  NotificationService.syncNativeScheduledNotifications(futurePayloads);

  // 2. Check if push alerts are enabled and not inside quiet hours
  if (preferences.channels?.push === false) {
    return [];
  }
  if (isWithinQuietHours(now, preferences)) {
    return [];
  }

  // 3. Fire any reminders currently within their active reminder window [triggerAt, validUntil]
  const firedMap = loadFiredMap();
  const newlyFired: FiredReminderAlert[] = [];
  const playSound = preferences.channels?.soundAndVibrate !== false;
  let firedMapDirty = false;

  for (const item of candidates) {
    const startMs = item.triggerAt.getTime();
    const endMs = item.validUntil.getTime();

    if (nowMs >= startMs && nowMs <= endMs) {
      const sysKey = `sys:${item.key}`;
      if (!firedMap[sysKey]) {
        const sent = await NotificationService.sendSystemNotification(item.title, item.body, {
          tag: item.key,
          id: hashStringToNotificationId(item.key),
          playSound,
          tab: item.tab,
          targetId: item.targetId,
          subject: item.subject,
        });
        if (sent) {
          firedMap[sysKey] = nowMs;
          firedMapDirty = true;
        }
      }

      if (!firedMap[item.key]) {
        firedMap[item.key] = nowMs;
        firedMapDirty = true;

        newlyFired.push({
          id: `alert-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          key: item.key,
          tab: item.tab,
          targetId: item.targetId,
          subject: item.subject,
          title: item.title,
          body: item.body,
          category: item.category,
          firedAt: nowMs,
        });
      }
    }
  }

  if (firedMapDirty) {
    saveFiredMap(firedMap);
  }

  return newlyFired;
};

/**
 * Returns the next upcoming reminder millisecond timestamp within the next 24h
 * so the browser can set a precise setTimeout right on the exact second!
 */
export const getNextReminderDelayMs = (params: {
  extraClasses: ExtraClassItem[];
  exams: ExamItem[];
  homework: HomeworkItem[];
  classSchedule: ClassScheduleItem[];
  preferences: NotificationPreferences;
}): number | null => {
  const now = new Date();
  const nowMs = now.getTime();
  const candidates = buildUpcomingReminderCandidates({ ...params, now });
  const firedMap = loadFiredMap();

  let nearestMs = Infinity;
  for (const c of candidates) {
    const t = c.triggerAt.getTime();
    if (t > nowMs && t - nowMs <= 24 * 60 * 60 * 1000 && !firedMap[c.key]) {
      if (t < nearestMs) {
        nearestMs = t;
      }
    }
  }

  if (!Number.isFinite(nearestMs)) return null;
  return Math.max(500, nearestMs - nowMs + 250);
};
