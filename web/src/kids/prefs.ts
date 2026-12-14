/**
 * 孩子练习的本机偏好：声音反馈、答对自动下一题、弹窗作答。
 * 声音/自动下一题默认开；弹窗作答按学科记：数学、英语默认开，其他学科默认关。
 */

const SOUND_KEY = 'kd.practice.sound';
const AUTO_KEY = 'kd.practice.autoNext';
const POPUP_PREFIX = 'kd.practice.popup:';

export function readPracticePrefs(): { sound: boolean; autoNext: boolean } {
  try {
    return {
      sound: window.localStorage.getItem(SOUND_KEY) !== 'off',
      autoNext: window.localStorage.getItem(AUTO_KEY) !== 'off',
    };
  } catch {
    return { sound: true, autoNext: true };
  }
}

export function writePracticePref(key: 'sound' | 'autoNext', on: boolean): void {
  try {
    window.localStorage.setItem(key === 'sound' ? SOUND_KEY : AUTO_KEY, on ? 'on' : 'off');
  } catch {
    // 隐私模式写不进去就只在这次会话里生效
  }
}

/** 学科默认：数学、英语弹窗作答，其余学科页面作答 */
export function popupDefaultFor(subject: string): boolean {
  return /数学|英语|english|math/i.test(subject);
}

export function readPopupPref(subject: string): boolean {
  try {
    const raw = window.localStorage.getItem(POPUP_PREFIX + subject);
    if (raw !== null) return raw !== 'off';
  } catch {
    // 隐私模式读不到就按学科默认
  }
  return popupDefaultFor(subject);
}

export function writePopupPref(subject: string, on: boolean): void {
  try {
    window.localStorage.setItem(POPUP_PREFIX + subject, on ? 'on' : 'off');
  } catch {
    // 隐私模式写不进去就只在这次会话里生效
  }
}
