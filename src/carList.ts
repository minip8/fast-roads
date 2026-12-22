// The cars as the menu lists them, apart from cars.ts (which builds on this), so that choosing one loads no physics or
// 3D code. kg: as raced, with fuel (test/carList.test.ts checks it against the physics).
export type CarId = 'drift' | 'lcgt3' | 'lcf1' | 'lc25';

export interface CarEntry {
  id: CarId; name: string;
  blurb: string;                            // what it is, in a few words
  powerKw: number;                          // peak power
  kg: number;
  storeKey: string;                         // this car's suffix on the circuit's localStorage key for best times
  halo?: boolean;                           // its body has a halo the F1 halo setting hides (the menu dims the row without)
  assist?: boolean;                         // it has the countersteer assist
  oneTyre?: boolean;                        // it races on a single all-weather tyre
}

export const CAR_LIST: Record<CarId, CarEntry> = {
  lcf1: { id: 'lcf1', name: 'F1 2026', blurb: 'Single-seater with active aero', storeKey: '.lcf1v3', halo: true, kg: 803,
    powerKw: 421 },   // the engine (Lc26Tune); a race adds the MGU-K's 350 kW
  lc25: { id: 'lc25', name: 'F1 2025', blurb: 'Ground-effect F1 with DRS', storeKey: '.lc25', halo: true, kg: 835,
    powerKw: 608 },   // the engine (Lc25Config); a race adds the MGU-K's 120 kW
  lcgt3: { id: 'lcgt3', name: 'GT3', blurb: 'Front-engined V8 GT racer', storeKey: '.lcgt3v2', kg: 1415,
    powerKw: 385 },   // AmgGt3Config's crank power under its endurance trim (354 kW at the driveshafts)
  drift: { id: 'drift', name: 'Drift car', blurb: 'Rear-drive V8 coupe built to slide', storeKey: '.drift', assist: true, oneTyre: true, kg: 1000,
    powerKw: 361 },   // the torque curve's peak: 460 Nm at 7,500 rpm
};
