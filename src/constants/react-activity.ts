import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import type { HeatmapData } from '../utils/transformers';

/**
 * Real commits per day in facebook/react from 2026-01-01 to 2026-12-30, the day they were saved.
 * A saved copy lets the home page show a history without spending the visitor's API quota.
 * One word per week starting on Sunday, one base-36 digit per day; the first and last weeks are partial.
 */
const WEEKS = [
  '000',
  '0030001 0032a52 27051a0 0918110 05a9440 1755220',
  '0132420 0f31420 0056100 0011700 0031210 0114033',
  '0120100 0004100 0121670 0211100 0101002 0002100',
  '0001200 0001000 0043113 3102020 0064120 0413600',
  '0232610 0685500 07aa100 0011b00 4343510 2322440',
  '0402110 03b1120 0002002 4648120 0379220 0128240',
  '3343110 0040000 0010010 0039000 0416100 0430130',
  '0420282 0000250 0312o00 0b42241 0433000 0g14250',
  '03i0a20 032l0a4 0110400 0000',
].join(' ');

dayjs.extend(utc);

const START = dayjs.utc('2026-01-01');

export const REACT_ACTIVITY: HeatmapData[] = [...WEEKS.replaceAll(' ', '')].map((digit, day) => ({
  date: START.add(day, 'day').format('YYYY-MM-DD'),
  count: parseInt(digit, 36),
}));

export const REACT_ACTIVITY_TOTAL = REACT_ACTIVITY.reduce((sum, day) => sum + day.count, 0);
