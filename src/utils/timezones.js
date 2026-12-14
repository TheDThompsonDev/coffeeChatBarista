import { SIGNUP_WINDOW } from '../config.js';

const CENTRAL_TIMEZONE = 'America/Chicago';
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function normalizeIntegerInRange(value, minimumValue, maximumValue) {
  const parsedNumber = Number(value);
  if (!Number.isInteger(parsedNumber)) return null;
  if (parsedNumber < minimumValue || parsedNumber > maximumValue) return null;
  return parsedNumber;
}

export function getCentralTimeNow() {
  const currentTime = new Date();
  return new Date(currentTime.toLocaleString('en-US', { timeZone: CENTRAL_TIMEZONE }));
}

export function getResolvedSignupWindow(scheduleSource = null) {
  const source = scheduleSource || {};

  const defaultDayOfWeek = SIGNUP_WINDOW.dayOfWeek;
  const defaultStartHour = SIGNUP_WINDOW.startHour;
  const defaultEndHour = SIGNUP_WINDOW.endHour;

  const resolvedDayOfWeek =
    normalizeIntegerInRange(source.signup_day_of_week ?? source.dayOfWeek, 0, 6) ?? defaultDayOfWeek;
  const resolvedStartHour =
    normalizeIntegerInRange(source.signup_start_hour ?? source.startHour, 0, 23) ?? defaultStartHour;

  let resolvedEndHour =
    normalizeIntegerInRange(source.signup_end_hour ?? source.endHour, 1, 23) ?? defaultEndHour;

  // Keep window valid even if stale/invalid data exists.
  if (resolvedEndHour <= resolvedStartHour) {
    resolvedEndHour = defaultEndHour > resolvedStartHour ? defaultEndHour : Math.min(23, resolvedStartHour + 1);
  }

  return {
    dayOfWeek: resolvedDayOfWeek,
    startHour: resolvedStartHour,
    endHour: resolvedEndHour
  };
}

// Use Central calendar days, not elapsed hours across a daylight-saving change.
// The optional date only extends the close of its own Monday–Sunday week.
export function getSignupTiming(settings = null) {
  const now = getCentralTimeNow();
  const { dayOfWeek, startHour, endHour } = getResolvedSignupWindow(settings);
  const day = (dayOfWeek + 6) % 7;
  const today = (now.getDay() + 6) % 7;
  const hour = today * 24 + now.getHours();
  const extendedDate = Date.parse(settings?.signup_extended_to);
  const offset = (extendedDate - getCurrentWeekStart(now).getTime()) / 86_400_000;
  const extended = Number.isInteger(offset) && offset > day && offset < 7;
  const closingDay = extended ? offset : day;
  const closed = hour >= closingDay * 24 + endHour;
  const open = hour >= day * 24 + startHour && !closed;

  let extension = null;
  if (extended) {
    const date = new Date(extendedDate).toLocaleDateString('en-US', {
      timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric'
    });
    extension = `${date} at ${formatHour(endHour)} CT`;
  }
  return { open, closed, extension, reminderDue: hour >= (day + 2) * 24 + 10 };
}

export function isSignupWindowOpen(settings = null) {
  return getSignupTiming(settings).open;
}

export function getCurrentWeekStart(centralTime = getCentralTimeNow()) {
  const dayOfWeek = centralTime.getDay();
  const daysToSubtractToGetMonday = dayOfWeek === 0 ? 6 : dayOfWeek - 1;

  // Encode the Central calendar date without applying the host's UTC offset.
  return new Date(Date.UTC(centralTime.getFullYear(), centralTime.getMonth(), centralTime.getDate() - daysToSubtractToGetMonday));
}

export function currentWeek() {
  return getCurrentWeekStart().toISOString().slice(0, 10);
}

export function addWeeks(startDate, numberOfWeeks) {
  const dateWithWeeksAdded = new Date(startDate);
  dateWithWeeksAdded.setDate(dateWithWeeksAdded.getDate() + (numberOfWeeks * 7));
  return dateWithWeeksAdded;
}

export function formatDate(dateToFormat) {
  return new Date(dateToFormat).toLocaleDateString('en-US', {
    timeZone: CENTRAL_TIMEZONE,
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  });
}

export function formatHour(hour24) {
  const hour12 = hour24 % 12 || 12;
  const amPm = hour24 >= 12 ? 'PM' : 'AM';
  return `${hour12}:00 ${amPm}`;
}

export function getSignupWindowDescription(scheduleSource = null) {
  const signupWindow = getResolvedSignupWindow(scheduleSource);
  const dayName = DAY_NAMES[signupWindow.dayOfWeek];
  const startTime = formatHour(signupWindow.startHour);
  const endTime = formatHour(signupWindow.endHour);
  return `${dayName} from ${startTime} to ${endTime} CT`;
}

