// The car and circuit ids the relay accepts by default.
export const NET_CARS = ['lcf1', 'lc25', 'lcgt3', 'drift'] as const;
export const NET_CIRCUITS = [
  'melbourne', 'shanghai', 'suzuka', 'miami', 'montreal', 'monaco', 'barcelona', 'spielberg', 'silverstone',
  'spa', 'hungaroring', 'zandvoort', 'monza', 'madrid', 'baku', 'singapore', 'austin', 'mexico', 'saopaulo',
  'lasvegas', 'lusail', 'yasmarina', 'bahrain', 'jeddah',
] as const;
export const DEFAULT_CIRCUIT: (typeof NET_CIRCUITS)[number] = 'melbourne';
