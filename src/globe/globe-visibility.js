// Distance to ~5% remaining contrast in a uniform column (e^-3).
// The clear-air term corresponds to 30 km; the globe already shades it.
const clearAir = 0.1;

export function weatherVisibilityKm(intensity, snow) {
    return 3 / (clearAir + (1.8 + 2 * snow) * intensity);
}

export function precipitationExtinction(visibilityKm) {
    return Math.max(0, 3 / visibilityKm - clearAir) / 1000;
}
