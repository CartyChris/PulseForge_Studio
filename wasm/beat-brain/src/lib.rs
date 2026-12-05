//! Beat Brain — heuristic, seeded music generation for PulseForge.
//!
//! "Algorithmically randomized, heuristically curated": every call samples many candidate beats
//! (or melodies) from style priors with a seeded PRNG, scores each against musical heuristics
//! (density, syncopation, kick/snare interplay, bar-to-bar variation; for melodies: stepwise
//! motion, leaps, range, cadence, repetition) and keeps the best. Integer-only arithmetic, so the
//! TypeScript mirror (src/engine/beat-brain.ts) produces bit-identical output and serves as the
//! fallback when WebAssembly is unavailable. Exports a plain C ABI — no wasm-bindgen needed.

pub const ROLES: usize = 6; // kick, snare, hat-closed, hat-open, perc, clap
pub const MAX_STEPS: usize = 64;
pub const MAX_NOTES: usize = 256;

static mut BEAT_OUT: [u8; ROLES * MAX_STEPS] = [0; ROLES * MAX_STEPS];
static mut NOTE_OUT: [u8; MAX_NOTES * 4] = [0; MAX_NOTES * 4];

pub struct Rng(u32);
impl Rng {
    pub fn new(seed: u32) -> Rng {
        let s = seed ^ 0x9E37_79B9;
        Rng(if s == 0 { 1 } else { s })
    }
    pub fn next(&mut self) -> u32 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        self.0 = x;
        x
    }
    /// uniform in 0..n (n ≤ 2^20), via the high bits of a 32×20-bit product
    pub fn below(&mut self, n: u32) -> u32 {
        ((self.next() as u64 * n as u64) >> 32) as u32
    }
}

// ───────────────────────────── beats ─────────────────────────────
// Per style, per role: 16 onset probabilities in per-mille. 1000 = anchor (always on).
// Styles: 0 trap, 1 boom-bap, 2 house, 3 drill, 4 lofi, 5 dnb, 6 afrobeats, 7 techno
#[rustfmt::skip]
pub const PRIORS: [[[u16; 16]; ROLES]; 8] = [
  // trap — half-time snare on 3, busy hats, syncopated kicks
  [[1000,0,120,250,0,0,350,120,0,0,550,100,0,250,120,0],
   [0,0,0,0,0,0,0,0,1000,0,0,0,0,0,0,60],
   [900,300,900,300,900,300,900,450,900,300,900,300,900,450,900,500],
   [0,0,0,0,0,0,0,80,0,0,0,0,0,0,0,180],
   [0,0,0,90,0,0,0,0,0,0,0,140,0,0,0,0],
   [0,0,0,0,0,0,0,0,700,0,0,0,0,0,0,0]],
  // boom-bap — backbeat 2 & 4, swung kicks, ghost snares
  [[1000,0,80,0,0,0,0,300,0,0,800,250,0,0,150,0],
   [0,0,0,0,1000,0,0,120,0,0,0,0,1000,0,0,150],
   [800,0,800,0,800,0,800,0,800,0,800,0,800,0,800,120],
   [0,0,0,0,0,0,0,0,0,0,0,0,0,0,150,0],
   [0,0,0,0,0,0,180,0,0,0,0,0,0,0,0,200],
   [0,0,0,0,300,0,0,0,0,0,0,0,300,0,0,0]],
  // house — four on the floor, offbeat open hats, clap 2 & 4
  [[1000,0,0,0,1000,0,0,0,1000,0,0,0,1000,0,0,80],
   [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
   [0,0,500,0,0,0,500,0,0,0,500,0,0,0,500,0],
   [0,0,950,0,0,0,950,0,0,0,950,0,0,0,950,0],
   [0,0,0,250,0,0,0,0,0,250,0,0,0,0,0,250],
   [0,0,0,0,1000,0,0,0,0,0,0,0,1000,0,0,0]],
  // drill — snare on 3 (+ late snare), sliding kicks
  [[1000,0,0,350,0,0,450,0,0,0,0,0,0,400,350,0],
   [0,0,0,0,0,0,0,0,1000,0,0,0,0,0,0,0],
   [900,0,700,500,900,0,750,500,900,0,700,500,900,0,750,500],
   [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
   [0,0,0,0,0,0,0,0,0,0,0,450,0,0,0,0],
   [0,0,0,0,0,0,0,0,0,0,0,0,600,0,0,0]],
  // lofi — lazy kicks, soft backbeat, sparse hats
  [[1000,0,0,0,0,0,0,250,0,0,700,0,0,0,0,0],
   [0,0,0,0,1000,0,0,0,0,0,0,0,1000,0,0,100],
   [700,0,600,0,700,0,600,0,700,0,600,0,700,0,600,0],
   [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
   [0,0,0,0,0,0,0,200,0,0,0,0,0,0,0,200],
   [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]],
  // dnb — two-step: kick 1 & 2-and, snare 2 & 4
  [[1000,0,0,0,0,0,0,0,0,0,1000,0,0,0,200,0],
   [0,0,0,0,1000,0,0,0,0,0,0,0,1000,0,0,200],
   [900,0,900,0,900,0,900,0,900,0,900,0,900,0,900,0],
   [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
   [0,0,0,0,0,0,0,300,0,300,0,0,0,0,0,0],
   [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]],
  // afrobeats — syncopated kick, rim/perc, clap on 3-ish
  [[1000,0,0,700,0,0,0,0,1000,0,0,600,0,0,0,0],
   [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
   [800,0,800,600,800,0,800,600,800,0,800,600,800,0,800,600],
   [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
   [0,0,0,800,0,0,700,0,0,0,800,0,0,700,0,0],
   [0,0,0,0,0,0,0,0,900,0,0,0,0,0,0,0]],
  // techno — relentless kick, offbeat hats, sparse clap
  [[1000,0,0,0,1000,0,0,0,1000,0,0,0,1000,0,0,0],
   [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
   [500,0,1000,0,500,0,1000,0,500,0,1000,0,500,0,1000,0],
   [0,0,600,0,0,0,600,0,0,0,600,0,0,0,600,0],
   [0,300,0,0,0,300,0,0,0,300,0,0,0,300,0,0],
   [0,0,0,0,700,0,0,0,0,0,0,0,700,0,0,0]],
];

fn clamp_i(v: i32, lo: i32, hi: i32) -> i32 {
    if v < lo { lo } else if v > hi { hi } else { v }
}

/// One candidate beat into `out` (ROLES × steps velocities, 0 = rest).
pub fn sample_beat(style: usize, steps: usize, density: i32, complexity: i32, rng: &mut Rng, out: &mut [u8]) {
    for v in out.iter_mut() { *v = 0; }
    let bars = steps / 16;
    let pri = &PRIORS[style % 8];
    for bar in 0..bars {
        let last = bar + 1 == bars && bars > 1;
        for r in 0..ROLES {
            for s in 0..16 {
                let p = pri[r][s] as i32;
                let i = r * steps + bar * 16 + s;
                // later bars vary more with complexity; the final bar of a phrase may fill
                let mut q = if p >= 1000 { 1000 } else { clamp_i(p * (50 + density) / 100, 0, 990) };
                if p < 1000 && bar > 0 { q = clamp_i(q + (complexity - 50) * q / 400, 0, 990); }
                if last && s >= 12 && (r == 1 || r == 4) && p < 1000 { q = clamp_i(q + complexity * 4, 0, 900); }
                if q > 0 && (rng.below(1000) as i32) < q {
                    let accent = if s % 4 == 0 { 104 } else if s % 2 == 0 { 88 } else { 70 };
                    let ghost = p < 250 && p < 1000;
                    let v = if ghost { 38 + rng.below(18) as i32 } else { accent + rng.below(20) as i32 };
                    out[i] = clamp_i(v, 1, 127) as u8;
                }
            }
        }
        // the open hat chokes a closed hat on the same step
        for s in 0..16 {
            let o = 3 * steps + bar * 16 + s;
            if out[o] > 0 { out[2 * steps + bar * 16 + s] = 0; }
        }
        // a kick under a backbeat snare blurs it (except four-on-the-floor styles)
        if style != 2 && style != 7 {
            for s in 0..16 {
                let k = bar * 16 + s;
                if out[steps + k] > 0 && pri[1][s] >= 1000 && pri[0][s] < 1000 { out[k] = 0; }
            }
        }
    }
}

/// Heuristic score: higher is better.
pub fn score_beat(style: usize, steps: usize, density: i32, complexity: i32, b: &[u8]) -> i32 {
    let bars = (steps / 16) as i32;
    let mut hits = 0i32;
    let mut sync = 0i32;
    let mut clash = 0i32;
    let mut pickup = 0i32;
    for i in 0..(ROLES * steps) { if b[i] > 0 { hits += 1; } }
    for s in 0..steps {
        let k = b[s] > 0;
        let sn = b[steps + s] > 0 || b[5 * steps + s] > 0;
        if (k || sn) && s % 2 == 1 { sync += 1; }
        if k && sn && style != 2 && style != 7 { clash += 1; }
        // a kick right before the backbeat drives into it
        if sn && s > 0 && b[s - 1] > 0 { pickup += 1; }
    }
    let target_hits = bars * (14 + density / 4 + complexity / 10);
    let target_sync = bars * (complexity / 25);
    // bar-to-bar variation: some, not chaos
    let mut var = 0i32;
    if bars > 1 {
        for r in 0..ROLES {
            for bar in 1..(bars as usize) {
                for s in 0..16 {
                    let a = b[r * steps + s] > 0;
                    let c = b[r * steps + bar * 16 + s] > 0;
                    if a != c { var += 1; }
                }
            }
        }
    }
    let target_var = (bars - 1) * (1 + complexity / 20);
    -( (hits - target_hits).abs() * 3 + (sync - target_sync).abs() * 4 + clash * 6 + (var - target_var).abs() * 2 ) + pickup.min(bars) * 2
}

/// Generate the best of `candidates` beats. Returns a pointer to ROLES × steps velocities.
pub fn generate_beat_into(style: u32, steps: u32, seed: u32, density: u32, complexity: u32, candidates: u32, out: &mut [u8]) {
    let steps = (steps as usize / 16).clamp(1, MAX_STEPS / 16) * 16;
    let style = style as usize % 8;
    let density = density.min(100) as i32;
    let complexity = complexity.min(100) as i32;
    let mut rng = Rng::new(seed);
    let mut cand = [0u8; ROLES * MAX_STEPS];
    let mut best_score = i32::MIN;
    for _ in 0..candidates.clamp(1, 512) {
        sample_beat(style, steps, density, complexity, &mut rng, &mut cand[..ROLES * steps]);
        let sc = score_beat(style, steps, density, complexity, &cand[..ROLES * steps]);
        if sc > best_score {
            best_score = sc;
            out[..ROLES * steps].copy_from_slice(&cand[..ROLES * steps]);
        }
    }
}

#[no_mangle]
pub extern "C" fn bb_generate_beat(style: u32, steps: u32, seed: u32, density: u32, complexity: u32, candidates: u32) -> *const u8 {
    unsafe {
        let out = &mut *core::ptr::addr_of_mut!(BEAT_OUT);
        generate_beat_into(style, steps, seed, density, complexity, candidates, out);
        out.as_ptr()
    }
}

// ───────────────────────────── melodies ─────────────────────────────
// mode 0 = melody (Markov walk over scale degrees + motif development), 1 = bassline (root-led)

fn scale_pcs(mask: u32, pcs: &mut [i32; 12]) -> usize {
    let mut n = 0;
    for pc in 0..12 { if mask & (1 << pc) != 0 { pcs[n] = pc as i32; n += 1; } }
    if n == 0 { pcs[0] = 0; n = 1; }
    n
}

fn degree_to_midi(d: i32, pcs: &[i32; 12], n: usize, base: i32) -> i32 {
    let n = n as i32;
    let oct = if d >= 0 { d / n } else { -((-d + n - 1) / n) };
    let idx = d - oct * n;
    base + 12 * oct + pcs[idx as usize]
}

const MEL_STEP_W: [(i32, u32); 9] = [(0, 120), (1, 260), (-1, 300), (2, 130), (-2, 150), (3, 50), (-3, 50), (4, 25), (-4, 25)];
const BASS_DEG_W: [(i32, u32); 6] = [(0, 520), (4, 170), (7, 90), (2, 80), (5, 80), (-3, 60)];

fn weighted(rng: &mut Rng, w: &[(i32, u32)]) -> i32 {
    let mut total = 0u32;
    for x in w { total += x.1; }
    let mut r = rng.below(total);
    for x in w { if r < x.1 { return x.0; } r -= x.1; }
    w[0].0
}

/// One candidate: returns note count; notes as (step, len, degree, vel) in `deg`.
fn sample_melody(mode: u32, steps: usize, density: i32, rng: &mut Rng, notes: &mut [(i32, i32, i32, i32); MAX_NOTES]) -> usize {
    let bars = (steps / 16).max(1);
    // motif rhythm for one bar
    let mut on = [false; 16];
    for s in 0..16 {
        let p = if mode == 1 {
            if s % 8 == 0 { 1000 } else if s % 4 == 0 { 450 } else if s % 2 == 0 { 220 } else { 90 }
        } else if s % 4 == 0 { 720 } else if s % 2 == 0 { 430 } else { 160 };
        let q = if p >= 1000 { 1000 } else { clamp_i(p * (50 + density) / 100, 0, 980) };
        on[s] = (rng.below(1000) as i32) < q;
    }
    on[0] = true;
    // motif pitches
    let mut motif = [0i32; 16];
    let mut d = if mode == 1 { 0 } else { weighted(rng, &[(0, 400), (2, 300), (4, 300)]) };
    for s in 0..16 {
        if !on[s] { continue; }
        if s > 0 {
            if mode == 1 { d = weighted(rng, &BASS_DEG_W); }
            else {
                // arch contour: lean up in the first half, down in the second
                let mut step = weighted(rng, &MEL_STEP_W);
                if s < 8 && step < 0 && rng.below(100) < 30 { step = -step; }
                if s >= 8 && step > 0 && rng.below(100) < 30 { step = -step; }
                d = clamp_i(d + step, -3, 10);
            }
        }
        motif[s] = d;
    }
    // develop over bars: A, A' (transposed / answered), A, cadence
    let shift = weighted(rng, &[(0, 300), (1, 250), (2, 250), (-1, 200)]);
    let mut count = 0usize;
    for bar in 0..bars {
        let phase = bar % 4;
        for s in 0..16 {
            if !on[s] || count >= MAX_NOTES { continue; }
            let mut deg = motif[s];
            if mode == 0 {
                if phase == 1 { deg += shift; if s >= 12 && rng.below(100) < 50 { deg += weighted(rng, &MEL_STEP_W); } }
                // cadence bar: the last beat leans toward rest (the fifth or the third)
                if phase == 3 && s >= 12 { deg = if motif[s] >= 3 { 4 } else { 2 }; }
            } else if phase == 3 && s >= 12 && rng.below(100) < 50 {
                deg = 4; // turnaround on the fifth
            }
            deg = clamp_i(deg, -3, 12);
            // length: up to the next onset
            let mut len = 1;
            while s + (len as usize) < 16 && !on[s + len as usize] && len < (if mode == 1 { 8 } else { 4 }) { len += 1; }
            let vel = (if s % 4 == 0 { 100 } else { 80 }) + rng.below(20) as i32;
            notes[count] = ((bar * 16 + s) as i32, len, deg, vel);
            count += 1;
        }
    }
    // melodic cadence: the last note resolves to the tonic
    if mode == 0 && count > 0 { notes[count - 1].2 = if notes[count - 1].2 >= 4 { 7 } else { 0 }; }
    count
}

fn score_melody(mode: u32, steps: usize, density: i32, notes: &[(i32, i32, i32, i32)]) -> i32 {
    let n = notes.len() as i32;
    if n == 0 { return i32::MIN / 2; }
    let bars = (steps / 16).max(1) as i32;
    let mut stepwise = 0; let mut leaps = 0; let mut repeats = 0; let mut run = 0;
    let mut lo = i32::MAX; let mut hi = i32::MIN;
    for i in 0..notes.len() {
        lo = lo.min(notes[i].2); hi = hi.max(notes[i].2);
        if i > 0 {
            let iv = (notes[i].2 - notes[i - 1].2).abs();
            if iv == 1 || iv == 2 { stepwise += 1; }
            if iv >= 4 { leaps += 1; }
            if iv == 0 { run += 1; if run >= 2 { repeats += 1; } } else { run = 0; }
        }
    }
    let range = hi - lo;
    let target_n = bars * (if mode == 1 { 3 + density / 25 } else { 4 + density / 16 });
    if mode == 1 {
        // a bassline leans on the root (about 55%) but must move: maximising roots alone
        // converged on one repeated note in 98% of rolls
        let roots = notes.iter().filter(|x| x.2 % 7 == 0).count() as i32;
        let mut seen = 0u32;
        for x in notes { seen |= 1 << ((x.2 + 3) as u32 & 31); }
        let distinct = seen.count_ones() as i32;
        return -(n - target_n).abs() * 3 - (roots - n * 55 / 100).abs() * 3 - leaps - (range - 7).max(0) * 3 - (distinct - 3).abs() * 4 - repeats * 2;
    }
    let target_step = n * 6 / 10;
    -(n - target_n).abs() * 3 - (stepwise - target_step).abs() * 2 - leaps * 3 - repeats * 4 - (range - 7).abs() * 2
}

pub fn generate_melody_into(mode: u32, scale_mask: u32, root: u32, base_midi: u32, steps: u32, seed: u32, density: u32, candidates: u32, out: &mut [u8]) -> u32 {
    let steps = (steps as usize / 16).clamp(1, MAX_STEPS / 16) * 16;
    let density = density.min(100) as i32;
    let mut pcs = [0i32; 12];
    let n = scale_pcs(scale_mask & 0xFFF, &mut pcs);
    let mut rng = Rng::new(seed ^ 0x51ED_270B);
    let mut cand = [(0i32, 0i32, 0i32, 0i32); MAX_NOTES];
    let mut best = [(0i32, 0i32, 0i32, 0i32); MAX_NOTES];
    let mut best_n = 0usize;
    let mut best_score = i32::MIN;
    for _ in 0..candidates.clamp(1, 512) {
        let c = sample_melody(mode, steps, density, &mut rng, &mut cand);
        let sc = score_melody(mode, steps, density, &cand[..c]);
        if sc > best_score { best_score = sc; best[..c].copy_from_slice(&cand[..c]); best_n = c; }
    }
    let base = base_midi as i32 + (root as i32 % 12);
    for i in 0..best_n {
        let (st, len, deg, vel) = best[i];
        out[i * 4] = st as u8;
        out[i * 4 + 1] = len as u8;
        out[i * 4 + 2] = clamp_i(degree_to_midi(deg, &pcs, n, base), 0, 127) as u8;
        out[i * 4 + 3] = clamp_i(vel, 1, 127) as u8;
    }
    best_n as u32
}

/// Returns the note count; read notes from bb_notes_ptr() as [step, len, midi, vel] × count.
#[no_mangle]
pub extern "C" fn bb_generate_melody(mode: u32, scale_mask: u32, root: u32, base_midi: u32, steps: u32, seed: u32, density: u32, candidates: u32) -> u32 {
    unsafe {
        let out = &mut *core::ptr::addr_of_mut!(NOTE_OUT);
        generate_melody_into(mode, scale_mask, root, base_midi, steps, seed, density, candidates, out)
    }
}

#[no_mangle]
pub extern "C" fn bb_notes_ptr() -> *const u8 {
    core::ptr::addr_of!(NOTE_OUT) as *const u8
}

#[no_mangle]
pub extern "C" fn bb_version() -> u32 { 1 }

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn deterministic_and_anchored() {
        let mut a = [0u8; ROLES * MAX_STEPS];
        let mut b = [0u8; ROLES * MAX_STEPS];
        generate_beat_into(1, 32, 42, 50, 50, 64, &mut a);
        generate_beat_into(1, 32, 42, 50, 50, 64, &mut b);
        assert_eq!(a[..], b[..]);
        // boom-bap backbeat anchors: snare on steps 4 and 12 of every bar
        for bar in 0..2 { assert!(a[32 + bar * 16 + 4] > 0 && a[32 + bar * 16 + 12] > 0); }
        assert!(a[0] > 0); // kick on the one
    }
    #[test]
    fn melody_in_scale() {
        let mut o = [0u8; MAX_NOTES * 4];
        let minor = (1 << 0) | (1 << 2) | (1 << 3) | (1 << 5) | (1 << 7) | (1 << 8) | (1 << 10);
        let n = generate_melody_into(0, minor, 9, 60, 64, 7, 50, 64, &mut o) as usize;
        assert!(n > 4);
        for i in 0..n { let pc = (o[i * 4 + 2] as i32 - 9).rem_euclid(12); assert!(minor & (1 << pc) != 0); }
    }
}
