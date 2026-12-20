use std::cell::RefCell;

const DX: [isize; 8] = [1, 1, 0, -1, -1, -1, 0, 1];
const DY: [isize; 8] = [0, 1, 1, 1, 0, -1, -1, -1];
#[inline]
fn distance(dir: usize, cos: f64) -> f64 {
    if DX[dir] == 0 { 1.0 } else if DY[dir] == 0 { cos } else { (1.0 + cos * cos).sqrt() }
}

#[derive(Clone, Copy)]
struct HeapEntry {
    idx: u32,
    val: f32,
}

#[inline]
fn less(a: HeapEntry, b: HeapEntry) -> bool {
    a.val < b.val || (a.val == b.val && a.idx < b.idx)
}

fn heap_push(heap: &mut Vec<HeapEntry>, entry: HeapEntry) {
    heap.push(entry);
    let mut i = heap.len() - 1;
    while i > 0 {
        let p = (i - 1) >> 1;
        if !less(heap[i], heap[p]) {
            break;
        }
        heap.swap(i, p);
        i = p;
    }
}

fn heap_pop(heap: &mut Vec<HeapEntry>) -> Option<HeapEntry> {
    if heap.is_empty() {
        return None;
    }
    let top = heap[0];
    let last = heap.pop().unwrap();
    if !heap.is_empty() {
        heap[0] = last;
        let n = heap.len();
        let mut i = 0;
        loop {
            let l = (i << 1) + 1;
            if l >= n {
                break;
            }
            let r = l + 1;
            let best = if r < n && less(heap[r], heap[l]) { r } else { l };
            if !less(heap[best], heap[i]) {
                break;
            }
            heap.swap(i, best);
            i = best;
        }
    }
    Some(top)
}

#[inline]
fn sanitize_f32(v: f32) -> f32 {
    if v.is_finite() {
        v
    } else {
        0.0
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
    visited: Vec<u8>,
    is_fixed: Vec<u8>,
    receiver: Vec<i32>,
    receiver_dir: Vec<u8>,
    stack: Vec<u32>,
    area: Vec<f32>,
    coeff: Vec<f64>,
    tmp_elev: Vec<f32>,
    heap: Vec<HeapEntry>,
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
        self.visited.resize(cells, 0);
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
        self.heap.clear();
        let heap_cap = cells.min(1 << 18);
        if self.heap.capacity() < heap_cap {
            self.heap.reserve(heap_cap - self.heap.capacity());
        }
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
        self.visited.fill(0);
        self.is_fixed.fill(0);
        self.receiver_dir.fill(0);
        self.stack.clear();
        self.heap.clear();

        // Step 1: Seed Priority-Flood from all SinkMask != 0 cells and outer boundary.
        for y in 0..h {
            let row = y * w;
            let border_y = y == 0 || y + 1 == h;
            for x in 0..w {
                let i = row + x;
                let e = sanitize_f32(self.elev[i]);
                self.out_elev[i] = e;
                let is_sink = border_y || x == 0 || x + 1 == w || self.sink_mask[i] != 0;
                if is_sink {
                    self.is_fixed[i] = 1;
                    self.visited[i] = 1;
                    self.filled[i] = e;
                    self.receiver[i] = -1;
                    heap_push(&mut self.heap, HeapEntry { idx: i as u32, val: e });
                }
            }
        }

        // Priority-Flood (Barnes 2014): builds depression-free D8 receivers and downstream->upstream stack.
        let wi = w as isize;
        let hi = h as isize;
        while let Some(entry) = heap_pop(&mut self.heap) {
            let u = entry.idx as usize;
            self.stack.push(entry.idx);
            let level = self.filled[u];
            let ux = (u % w) as isize;
            let uy = (u / w) as isize;

            for dir in 0..8 {
                let nx = ux + DX[dir];
                let ny = uy + DY[dir];
                if nx < 0 || nx >= wi || ny < 0 || ny >= hi {
                    continue;
                }
                let v = (ny as usize) * w + (nx as usize);
                if self.visited[v] != 0 {
                    continue;
                }
                self.visited[v] = 1;
                let ev = self.out_elev[v];
                let next_level = if ev > level { ev } else { level };
                self.filled[v] = next_level;
                self.receiver[v] = u as i32;
                self.receiver_dir[v] = dir as u8;
                heap_push(
                    &mut self.heap,
                    HeapEntry {
                        idx: v as u32,
                        val: next_level,
                    },
                );
            }
        }

        // 严格降坡时选择物理坡度最大的下游。平地保留洪泛树，确保拓扑无环。
        for i in 0..cells {
            if self.is_fixed[i] != 0 { continue; }
            let c = self.row_cos[i / w] as f64;
            let mut best = 0.0;
            for d in 0..8 {
                let j = (i as isize + DY[d] * wi + DX[d]) as usize;
                let drop = self.filled[i] as f64 - self.filled[j] as f64;
                if drop <= 0.0 { continue; }
                let slope = drop / distance(d, c);
                if slope > best {
                    best = slope;
                    self.receiver[i] = j as i32;
                    self.receiver_dir[i] = d as u8;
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

        // Precompute stream-power coefficient k * A^m / dx^n once (A and dx are constant across iterations).
        if k > 0.0 && iterations > 0 {
            self.coeff.fill(0.0);
            for &u in &self.stack {
                let i = u as usize;
                if self.is_fixed[i] != 0 || self.receiver[i] < 0 {
                    continue;
                }
                let a = self.area[i] as f64;
                if a <= 0.0 {
                    continue;
                }
                let am = if sqrt_m { a.sqrt() } else { a.powf(m) };
                let dx = distance(self.receiver_dir[i] as usize, self.row_cos[i / w] as f64);
                self.coeff[i] = if linear_n {
                    k * am / dx
                } else {
                    k * am / dx.powf(n)
                };
            }
        }

        for _ in 0..iterations {
            // Downstream -> upstream implicit stream-power incision
            if k > 0.0 {
                for &u in &self.stack {
                    let i = u as usize;
                    if self.is_fixed[i] != 0 {
                        continue;
                    }
                    let r = self.receiver[i];
                    if r < 0 {
                        continue;
                    }
                    let h_old = self.out_elev[i] as f64;
                    let h_r = self.out_elev[r as usize] as f64;
                    if h_old <= h_r {
                        continue;
                    }
                    let c = self.coeff[i];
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
                        let min_h = (sanitize_f32(self.elev[i]) as f64) - max_drop_f64;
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
                        let c = self.row_cos[y] as f64;
                        let extra = 1.0 / (c * c) - 1.0;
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

        // Step 4: Quantize log1p(area) to 0..255 in OutOrder.
        const ORDER_SCALE: f64 = 255.0 / 12.0;
        for i in 0..cells {
            let a = (self.area[i] as f64).max(0.0);
            let q = (a.ln_1p() * ORDER_SCALE + 0.5).floor().clamp(0.0, 255.0) as u8;
            self.out_order[i] = q;
        }
    }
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
        );
    });
}
