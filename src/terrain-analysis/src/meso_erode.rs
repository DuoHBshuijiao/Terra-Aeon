use std::cell::RefCell;
use std::cmp::Reverse;
use std::collections::BinaryHeap;

const DX: [isize; 8] = [1, 1, 0, -1, -1, -1, 0, 1];
const DY: [isize; 8] = [0, 1, 1, 1, 0, -1, -1, -1];
#[inline]
fn distance(dir: usize, cos: f64) -> f64 {
    if DX[dir] == 0 { 1.0 } else if DY[dir] == 0 { cos } else { (1.0 + cos * cos).sqrt() }
}

// Inputs are finite f32 values. Sort by elevation and then by the original
// row-major index, including across signed zero. Keep the level itself in
// filled[] so the queue never changes the value used by the flood.
#[inline]
fn flood_key(level: f32, index: usize) -> Reverse<u64> {
    let bits = if level == 0.0 { 0 } else { level.to_bits() };
    let ordered = if bits >> 31 == 0 { bits ^ 0x8000_0000 } else { !bits };
    Reverse(((ordered as u64) << 32) | index as u64)
}

#[inline]
fn sanitize_f32(v: f32) -> f32 {
    if v.is_finite() {
        v
    } else {
        0.0
    }
}

// Flood levels are non-decreasing. Split the queue into ordered height
// bands to keep each heap small. The exact (height, index) key still
// orders every entry, including ties, negative heights and the last band.
const BANDS: usize = 8192;

#[inline]
fn band(level: f32) -> usize {
    (level as usize).min(BANDS - 1)
}

#[inline]
fn pending_neighbors(flags: &[u8], u: usize, w: usize, offsets: &[isize; 8]) -> u8 {
    let cells = flags.len();
    // Each cell is discovered once. Test the eight flags together,
    // then visit just the set bits in the original D8 order. A free
    // cell implies w,h >= 3, so the eight offsets are distinct.
    if u > w && u < cells - w - 2 {
        let row = |j: usize| u32::from_le_bytes(flags[j - 1..j + 3].try_into().unwrap());
        // Load four bytes, ignoring the extra one. For [L,C,R,0] the
        // third product byte is L*high + C*middle + R*low. The weights
        // are disjoint D8 bits (NW,N,NE = 32,64,128), so no byte carries.
        let north = row(u - w) & 0x010101;
        let middle = row(u) & 0x010001;
        let south = row(u + w) & 0x010101;
        ((north.wrapping_mul(0x204080) | middle.wrapping_mul(0x100001)
            | south.wrapping_mul(0x080402)) >> 16) as u8
    } else {
        let mut mask = 0;
        for (dir, &offset) in offsets.iter().enumerate() {
            let v = (u as isize + offset) as usize;
            if v < cells { mask |= flags[v] << dir; }
        }
        mask
    }
}

#[derive(Default)]
struct MesoErode {
    w: usize,
    h: usize,
    // ABI slots 0..4
    elev: Vec<f32>,
    runoff: Vec<f32>,
    sink_mask: Vec<u8>,
    out_elev: Vec<f32>,
    out_order: Vec<u8>,
    row_cos: Vec<f32>,
    // Internal scratch buffers
    filled: Vec<f32>,
    unvisited: Vec<u8>,
    is_fixed: Vec<u8>,
    receiver: Vec<i32>,
    receiver_dir: Vec<u8>,
    stack: Vec<u32>,
    area: Vec<f32>,
    coeff: Vec<f64>,
    tmp_elev: Vec<f32>,
    bands: Vec<BinaryHeap<Reverse<u64>>>,
}

impl MesoErode {
    fn prepare(&mut self, w: usize, h: usize) -> bool {
        let Some(cells) = w.checked_mul(h) else {
            return false;
        };
        if cells == 0 || cells > isize::MAX as usize / 8 {
            return false;
        }
        self.row_cos.resize(h, 1.0);
        self.row_cos.fill(1.0);
        self.w = w;
        self.h = h;
        self.elev.resize(cells, 0.0);
        self.runoff.resize(cells, 0.0);
        self.sink_mask.resize(cells, 0);
        self.out_elev.resize(cells, 0.0);
        self.out_elev.fill(0.0);
        self.out_order.resize(cells, 0);
        self.out_order.fill(0);

        self.filled.resize(cells, 0.0);
        self.unvisited.resize(cells, 0);
        self.is_fixed.resize(cells, 0);
        self.receiver.resize(cells, -1);
        self.receiver_dir.resize(cells, 0);
        self.stack.clear();
        if self.stack.capacity() < cells {
            self.stack.reserve(cells);
        }
        self.area.resize(cells, 0.0);
        self.coeff.resize(cells, 0.0);
        self.tmp_elev.resize(cells, 0.0);
        self.bands.resize_with(BANDS, BinaryHeap::new);
        true
    }

    fn run(
        &mut self,
        w: usize,
        h: usize,
        iterations: u32,
        k_incision: f32,
        m_exp: f32,
        n_exp: f32,
        diff_coeff: f32,
        max_drop: f32,
        emit_order: bool,
    ) {
        // Explicitly zero all output buffers at the start of every run to prevent dirty data.
        self.out_elev.fill(0.0);
        self.out_order.fill(0);
        self.receiver.fill(-1);

        let Some(cells) = w.checked_mul(h) else {
            return;
        };
        if cells == 0 || w != self.w || h != self.h || self.elev.len() != cells {
            return;
        }

        for c in &mut self.row_cos {
            *c = sanitize_f32(*c).clamp(0.15, 1.0);
        }
        self.stack.clear();
        for queue in &mut self.bands {
            queue.clear();
            // Bound retained capacity across worlds with different relief.
            if queue.capacity() > 256 { queue.shrink_to(256); }
        }

        // Step 1: Seed Priority-Flood from all SinkMask != 0 cells and outer boundary.
        let mut has_free_cell = false;
        for y in 0..h {
            let row = y * w;
            let border_y = y == 0 || y + 1 == h;
            for x in 0..w {
                let i = row + x;
                let e = sanitize_f32(self.elev[i]);
                self.out_elev[i] = e;
                let is_sink = border_y || x == 0 || x + 1 == w || self.sink_mask[i] != 0;
                self.is_fixed[i] = is_sink as u8;
                self.unvisited[i] = (!is_sink) as u8;
                if is_sink {
                    self.filled[i] = e;
                } else {
                    has_free_cell = true;
                }
            }
        }

        if !has_free_cell {
            if emit_order {
                for (out, &r) in self.out_order.iter_mut().zip(&self.runoff) {
                    if r.is_finite() && r > 0.0 { *out = flow_order(r); }
                }
            }
            return;
        }

        // Priority-Flood (Barnes 2014): builds depression-free D8 receivers and downstream->upstream stack.
        let wi = w as isize;
        let offsets = [1, wi + 1, wi, wi - 1, -1, -wi - 1, -wi, 1 - wi];
        // Only fixed cells bordering an interior free cell can start a flood.
        // In a row-major grid, offsets that cross a row boundary land on
        // the opposite fixed edge. Out-of-range offsets have no neighbours.
        for i in 0..cells {
            if self.is_fixed[i] == 0 { continue; }
            if pending_neighbors(&self.unvisited, i, w, &offsets) != 0 {
                self.bands[band(self.filled[i])].push(flood_key(self.filled[i], i));
            }
        }
        let mut current = 0;
        while current < BANDS {
            let Some(Reverse(key)) = self.bands[current].pop() else {
                current += 1;
                continue;
            };
            let u = key as u32 as usize;
            self.stack.push(u as u32);
            let level = self.filled[u];

            let mut pending = pending_neighbors(&self.unvisited, u, w, &offsets);
            while pending != 0 {
                let dir = pending.trailing_zeros() as usize;
                pending &= pending - 1;
                let v = (u as isize + offsets[dir]) as usize;
                self.unvisited[v] = 0;
                let ev = self.out_elev[v];
                let next_level = if ev > level { ev } else { level };
                self.filled[v] = next_level;
                self.receiver[v] = u as i32;
                // All free cells receive a direction here before D8 or
                // incision can read it. Fixed cells never use a direction.
                self.receiver_dir[v] = dir as u8;
                self.bands[band(next_level)].push(flood_key(next_level, v));
            }
        }

        // Keep the original D8 tie order and divide in f64. Reuse the
        // latitude-dependent distances for the entire row.
        for y in 1..h.saturating_sub(1) {
            let cos = self.row_cos[y] as f64;
            let diagonal = (1.0 + cos * cos).sqrt();
            let distances = [cos, diagonal, 1.0, diagonal, cos, diagonal, 1.0, diagonal];
            for i in y * w + 1..(y + 1) * w - 1 {
                if self.is_fixed[i] != 0 { continue; }
                let level = self.filled[i] as f64;
                let mut best = 0.0;
                let mut dir = 0;
                for d in 0..8 {
                    let j = (i as isize + offsets[d]) as usize;
                    let slope = (level - self.filled[j] as f64) / distances[d];
                    if slope > best {
                        best = slope;
                        dir = d;
                    }
                }
                if best > 0.0 {
                    self.receiver[i] = (i as isize + offsets[dir]) as i32;
                    self.receiver_dir[i] = dir as u8;
                }
            }
        }

        // Step 2: Accumulate drainage area weighted by runoff in reverse topological order (upstream -> downstream).
        for i in 0..cells {
            let r = self.runoff[i];
            self.area[i] = if r.is_finite() && r > 0.0 { r } else { 0.0 };
        }
        for &u in self.stack.iter().rev() {
            let i = u as usize;
            let r = self.receiver[i];
            if r >= 0 {
                self.area[r as usize] += self.area[i];
            }
        }

        // Step 3: FastScape implicit stream-power incision + light 3x3 hillslope diffusion.
        let k = if k_incision.is_finite() && k_incision > 0.0 {
            k_incision as f64
        } else {
            0.0
        };
        let m = if m_exp.is_finite() { m_exp as f64 } else { 0.45 };
        let n = if n_exp.is_finite() && n_exp > 0.0 {
            n_exp as f64
        } else {
            1.0
        };
        let diff = if diff_coeff.is_finite() && diff_coeff > 0.0 {
            (diff_coeff as f64).min(0.5)
        } else {
            0.0
        };
        let max_drop_f64 = if max_drop.is_finite() && max_drop > 0.0 {
            max_drop as f64
        } else {
            0.0
        };
        let linear_n = (n - 1.0).abs() <= 1e-4;
        let sqrt_m = (m - 0.5).abs() <= 1e-6;

        let coefficient = |i: usize| {
            let a = self.area[i] as f64;
            if a <= 0.0 { return 0.0; }
            let am = if sqrt_m { a.sqrt() } else { a.powf(m) };
            let dx = distance(self.receiver_dir[i] as usize, self.row_cos[i / w] as f64);
            if linear_n { k * am / dx } else { k * am / dx.powf(n) }
        };
        // Reuse coefficients only when several iterations share the routing.
        // A single pass can skip the power entirely on flat or uphill links.
        if k > 0.0 && iterations > 1 {
            self.coeff.fill(0.0);
            for &u in &self.stack {
                let i = u as usize;
                if self.is_fixed[i] == 0 && self.receiver[i] >= 0 {
                    self.coeff[i] = coefficient(i);
                }
            }
        }

        for _ in 0..iterations {
            // Downstream -> upstream implicit stream-power incision
            if k > 0.0 {
                for &u in &self.stack {
                    let i = u as usize;
                    // Fixed cells have no receiver and remain at -1.
                    let r = self.receiver[i];
                    if r < 0 {
                        continue;
                    }
                    let h_old = self.out_elev[i] as f64;
                    let h_r = self.out_elev[r as usize] as f64;
                    if h_old <= h_r {
                        continue;
                    }
                    let c = if iterations == 1 { coefficient(i) } else { self.coeff[i] };
                    if c <= 0.0 {
                        continue;
                    }
                    let mut h_new = if linear_n {
                        (h_old + c * h_r) / (1.0 + c)
                    } else {
                        let mut h_cur = h_old;
                        for _ in 0..3 {
                            let dh = (h_cur - h_r).max(1e-6);
                            let p = c * dh.powf(n - 1.0);
                            let f = (h_cur - h_old) + p * dh;
                            let df = 1.0 + n * p;
                            h_cur = (h_cur - f / df).clamp(h_r, h_old);
                        }
                        h_cur
                    };
                    if max_drop_f64 > 0.0 {
                        // Each stack entry appears once. On the first pass
                        // h_old is still the sanitized input elevation.
                        let original = if iterations == 1 { h_old } else { sanitize_f32(self.elev[i]) as f64 };
                        let min_h = original - max_drop_f64;
                        if h_new < min_h {
                            h_new = min_h;
                        }
                    }
                    self.out_elev[i] = h_new as f32;
                }
            }

            // Light 1-pass 3x3 hillslope diffusion on non-sink interior cells
            if diff > 0.0 && w >= 3 && h >= 3 {
                self.tmp_elev.copy_from_slice(&self.out_elev);
                for y in 1..(h - 1) {
                    let row = y * w;
                    let c = self.row_cos[y] as f64;
                    let extra = 1.0 / (c * c) - 1.0;
                    for x in 1..(w - 1) {
                        let i = row + x;
                        if self.is_fixed[i] != 0 {
                            continue;
                        }
                        let sum = (self.out_elev[i - w - 1] as f64)
                            + (self.out_elev[i - w] as f64)
                            + (self.out_elev[i - w + 1] as f64)
                            + (self.out_elev[i - 1] as f64)
                            + (self.out_elev[i] as f64)
                            + (self.out_elev[i + 1] as f64)
                            + (self.out_elev[i + w - 1] as f64)
                            + (self.out_elev[i + w] as f64)
                            + (self.out_elev[i + w + 1] as f64);
                        let avg = (sum + extra * (self.out_elev[i-1] as f64 + self.out_elev[i+1] as f64))
                            / (9.0 + 2.0 * extra);
                        let h0 = self.out_elev[i] as f64;
                        let mut h_next = h0 + diff * (avg - h0);
                        if max_drop_f64 > 0.0 {
                            let min_h = (sanitize_f32(self.elev[i]) as f64) - max_drop_f64;
                            if h_next < min_h {
                                h_next = min_h;
                            }
                        }
                        self.tmp_elev[i] = h_next as f32;
                    }
                }
                self.out_elev.copy_from_slice(&self.tmp_elev);
            }
        }

        if !emit_order { return; }

        // Step 4: Quantize log1p(area) to 0..255 in OutOrder.
        for i in 0..cells {
            if self.area[i] > 0.0 { self.out_order[i] = flow_order(self.area[i]); }
        }
    }
}

#[inline]
fn flow_order(area: f32) -> u8 {
    const ORDER_SCALE: f64 = 255.0 / 12.0;
    ((area as f64).ln_1p() * ORDER_SCALE + 0.5).floor().clamp(0.0, 255.0) as u8
}

thread_local! {
    static MESO: RefCell<MesoErode> = RefCell::new(MesoErode::default());
}

#[no_mangle]
pub extern "C" fn meso_prepare(w: u32, h: u32) -> u32 {
    MESO.with(|m| u32::from(m.borrow_mut().prepare(w as usize, h as usize)))
}

#[no_mangle]
pub extern "C" fn meso_buffer(slot: u32) -> usize {
    MESO.with(|m| {
        let mut m = m.borrow_mut();
        match slot {
            0 => m.elev.as_mut_ptr() as usize,
            1 => m.runoff.as_mut_ptr() as usize,
            2 => m.sink_mask.as_mut_ptr() as usize,
            3 => m.out_elev.as_mut_ptr() as usize,
            4 => m.out_order.as_mut_ptr() as usize,
            5 => m.row_cos.as_mut_ptr() as usize,
            6 => m.receiver.as_mut_ptr() as usize,
            _ => 0,
        }
    })
}

#[no_mangle]
pub extern "C" fn meso_run(
    w: u32,
    h: u32,
    iterations: u32,
    k_incision: f32,
    m_exp: f32,
    n_exp: f32,
    diff_coeff: f32,
    max_drop: f32,
) {
    MESO.with(|m| {
        m.borrow_mut().run(
            w as usize,
            h as usize,
            iterations,
            k_incision,
            m_exp,
            n_exp,
            diff_coeff,
            max_drop,
            true,
        );
    });
}

// Intermediate passes rebuild drainage and stream power exactly as meso_run.
// No consumer reads the log-quantized order until the final routing pass.
#[no_mangle]
pub extern "C" fn meso_incision(
    w: u32, h: u32, k_incision: f32, m_exp: f32, n_exp: f32, diff_coeff: f32, max_drop: f32,
) {
    MESO.with(|m| {
        m.borrow_mut().run(w as usize, h as usize, 1, k_incision, m_exp, n_exp, diff_coeff, max_drop, false);
    });
}
