import { describe, expect, it } from 'vitest';
import { readUserAgent } from './user-agent';

const UA = {
  iphone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  androidChrome:
    'Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
  androidTablet:
    'Mozilla/5.0 (Linux; Android 13; SM-X200) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  ipad: 'Mozilla/5.0 (iPad; CPU OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1',
  windows:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
  facebookIos:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/470.0.0.0;FBBV/1]',
  instagramAndroid:
    'Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0 Mobile Safari/537.36 Instagram 335.0.0.0 Android',
  tiktok:
    'Mozilla/5.0 (Linux; Android 12; TECNO KI5q; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120 Mobile Safari/537.36 musical_ly_2023 BytedanceWebview/d8a21c6',
  kaios: 'Mozilla/5.0 (Mobile; Nokia 8000 4G; rv:84.0) Gecko/84.0 Firefox/84.0 KAIOS/3.0',
};

describe('readUserAgent', () => {
  it.each([
    ['iphone', 'phone', 'iOS', false],
    ['androidChrome', 'phone', 'Android', false],
    ['androidTablet', 'tablet', 'Android', false],
    ['ipad', 'tablet', 'iOS', false],
    ['windows', 'desktop', 'Windows', false],
    ['mac', 'desktop', 'macOS', false],
    ['facebookIos', 'phone', 'iOS', true],
    ['instagramAndroid', 'phone', 'Android', true],
    ['tiktok', 'phone', 'Android', true],
    ['kaios', 'phone', null, false],
  ] as const)('%s → %s / %s / in-app %s', (name, device, os, inApp) => {
    expect(readUserAgent(UA[name])).toEqual({ deviceType: device, osFamily: os, inApp });
  });

  it('nothing → unknown', () => {
    expect(readUserAgent(null)).toEqual({ deviceType: 'unknown', osFamily: null, inApp: false });
  });
});
