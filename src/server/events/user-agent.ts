/**
 * A deliberately small User-Agent reader: device type, OS family and "in-app browser".
 * Only these three derived values are stored; the User-Agent string itself never is.
 * (A full parser library would be ~100 KB for answers we don't need.)
 */
export type DeviceType = 'phone' | 'tablet' | 'desktop' | 'unknown';
export type OsFamily = 'iOS' | 'Android' | 'Windows' | 'macOS' | 'ChromeOS' | 'Linux';

export function deviceType(ua: string): DeviceType {
  if (!ua) return 'unknown';
  // Android tablets omit "Mobile" (anywhere in the string; in-app browsers append text).
  if (/iPad|Tablet|PlayBook|Silk|Kindle|SM-T\d/i.test(ua)) return 'tablet';
  if (/Android/i.test(ua) && !/Mobile/i.test(ua)) return 'tablet';
  if (/Mobi|iPhone|iPod|Android|Windows Phone|BlackBerry|Opera Mini|KaiOS/i.test(ua))
    return 'phone';
  if (/Windows NT|Macintosh|Mac OS X|X11|CrOS|Linux/i.test(ua)) return 'desktop';
  return 'unknown';
}

export function osFamily(ua: string): OsFamily | null {
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iOS';
  if (/Android/i.test(ua)) return 'Android';
  if (/Windows/i.test(ua)) return 'Windows';
  if (/CrOS/i.test(ua)) return 'ChromeOS';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'macOS';
  if (/Linux|X11/i.test(ua)) return 'Linux';
  return null;
}

/** Facebook, Instagram, TikTok, Snapchat, LinkedIn, X, Line, WeChat… in-app browsers. */
export function isInAppBrowser(ua: string): boolean {
  return /FBAN|FBAV|FB_IAB|FBIOS|Instagram|musical_ly|BytedanceWebview|TikTok|Snapchat|LinkedInApp|Twitter|Line\/|MicroMessenger|GSA\/|; wv\)/i.test(
    ua,
  );
}

export function readUserAgent(ua: string | null) {
  const s = (ua ?? '').slice(0, 512);
  return { deviceType: deviceType(s), osFamily: osFamily(s), inApp: isInAppBrowser(s) };
}
