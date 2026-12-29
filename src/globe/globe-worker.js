import { createField } from './globe-field.js';
import { paintRows } from './globe-textures.js';

let field;
let radiusKm;
self.onmessage = ({ data }) => {
    if (data.terrain) {
        field = createField(data.terrain);
        radiusKm = data.terrain.radiusKm;
        return;
    }
    const pixels = new Uint8Array(256 * 256 * 4);
    paintRows(field, radiusKm, data.tile, pixels);
    self.postMessage({ id: data.id, pixels }, [pixels.buffer]);
};
