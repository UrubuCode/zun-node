//! AES-OCB (RFC 7253): an AEAD that encrypts and authenticates in one pass.
//!
//! Every block is whitened with an offset that steps by a key-dependent value
//! picked by the number of trailing zeros of the block's index; the tag is the
//! encrypted checksum of the plaintext, mixed with a hash of the associated
//! data built the same way. The state is online: whole blocks come out as they
//! go in, and only the last partial one waits for [`Ocb::finish`].

type Block = [u8; 16];

fn xor(a: &Block, b: &Block) -> Block {
    core::array::from_fn(|i| a[i] ^ b[i])
}

/// Multiplication by x in GF(2^128), most significant bit first.
fn double(block: &Block) -> Block {
    let value = u128::from_be_bytes(*block);
    ((value << 1) ^ (if value >> 127 == 1 { 0x87 } else { 0 })).to_be_bytes()
}

/// `block || 1 || 0*`
fn padded(partial: &[u8]) -> Block {
    let mut block = [0u8; 16];
    block[..partial.len()].copy_from_slice(partial);
    block[partial.len()] = 0x80;
    block
}

/// The running offset and what it has seen so far, for either region.
#[derive(Clone)]
struct Lane {
    offset: Block,
    index: u64,
    /// The checksum of the plaintext, or the sum of the hashed data.
    sum: Block,
    pending: Vec<u8>,
}

impl Lane {
    fn new(offset: Block) -> Lane {
        Lane { offset, index: 0, sum: [0; 16], pending: Vec::with_capacity(16) }
    }

    /// Take `data` in and hand every block that is now whole to `each`.
    fn feed(&mut self, data: &[u8], mut each: impl FnMut(&mut Lane, Block)) {
        self.pending.extend_from_slice(data);
        let input = std::mem::take(&mut self.pending);
        let mut blocks = input.chunks_exact(16);
        for block in &mut blocks {
            self.index += 1;
            each(self, block.try_into().unwrap_or_default());
        }
        self.pending = blocks.remainder().to_vec();
    }
}

pub(crate) struct Ocb {
    /// `L_*`, `L_$`, then `L_0`, `L_1`, ... as far as they were needed.
    star: Block,
    dollar: Block,
    steps: Vec<Block>,
    data: Lane,
    aad: Lane,
    pub(crate) tag_length: usize,
}

impl Ocb {
    /// `encrypt` is the block cipher under the key; `nonce` has 1 to 15 bytes.
    pub(crate) fn new(encrypt: &dyn Fn(Block) -> Block, nonce: &[u8], tag_length: usize) -> Ocb {
        let star = encrypt([0; 16]);
        let dollar = double(&star);
        let mut block = [0u8; 16];
        block[16 - nonce.len()..].copy_from_slice(nonce);
        block[15 - nonce.len()] |= 1;
        block[0] |= (((tag_length * 8) % 128) as u8) << 1;
        let bottom = u32::from(block[15] & 0x3f);
        block[15] &= 0xc0;
        let top = encrypt(block);
        let mut stretch = [0u8; 24];
        stretch[..16].copy_from_slice(&top);
        for i in 0..8 {
            stretch[16 + i] = top[i] ^ top[i + 1];
        }
        let (bytes, bits) = ((bottom / 8) as usize, bottom % 8);
        let offset = core::array::from_fn(|i| {
            let pair = u16::from_be_bytes([stretch[bytes + i], stretch.get(bytes + i + 1).copied().unwrap_or(0)]);
            ((pair << bits) >> 8) as u8
        });
        Ocb {
            star,
            dollar,
            steps: vec![double(&dollar)],
            data: Lane::new(offset),
            aad: Lane::new([0; 16]),
            tag_length,
        }
    }

    pub(crate) fn update_aad(&mut self, encrypt: &dyn Fn(Block) -> Block, data: &[u8]) {
        let steps = &mut self.steps;
        self.aad.feed(data, |lane, block| {
            lane.offset = xor(&lane.offset, &step(steps, lane.index));
            lane.sum = xor(&lane.sum, &encrypt(xor(&block, &lane.offset)));
        });
    }

    /// `cipher` is the block operation of the direction, `sealing` whether that
    /// is encryption.
    pub(crate) fn update(&mut self, cipher: &dyn Fn(Block) -> Block, sealing: bool, data: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(data.len() + 16);
        let steps = &mut self.steps;
        self.data.feed(data, |lane, block| {
            lane.offset = xor(&lane.offset, &step(steps, lane.index));
            let result = xor(&cipher(xor(&block, &lane.offset)), &lane.offset);
            lane.sum = xor(&lane.sum, if sealing { &block } else { &result });
            out.extend_from_slice(&result);
        });
        out
    }

    /// The bytes of the last, partial block, and the tag.
    pub(crate) fn finish(&mut self, encrypt: &dyn Fn(Block) -> Block, sealing: bool) -> (Vec<u8>, Vec<u8>) {
        let mut out = Vec::new();
        let last = std::mem::take(&mut self.data.pending);
        if !last.is_empty() {
            self.data.offset = xor(&self.data.offset, &self.star);
            let pad = encrypt(self.data.offset);
            out = last.iter().zip(pad).map(|(byte, mask)| byte ^ mask).collect();
            self.data.sum = xor(&self.data.sum, &padded(if sealing { &last } else { &out }));
        }
        let rest = std::mem::take(&mut self.aad.pending);
        if !rest.is_empty() {
            self.aad.offset = xor(&self.aad.offset, &self.star);
            self.aad.sum = xor(&self.aad.sum, &encrypt(xor(&padded(&rest), &self.aad.offset)));
        }
        let mixed = xor(&xor(&self.data.sum, &self.data.offset), &self.dollar);
        let tag = xor(&encrypt(mixed), &self.aad.sum);
        (out, tag[..self.tag_length].to_vec())
    }
}

/// `L_{ntz(index)}`, doubling the list as far as it takes.
fn step(steps: &mut Vec<Block>, index: u64) -> Block {
    let wanted = index.trailing_zeros() as usize;
    while steps.len() <= wanted {
        steps.push(double(&steps[steps.len() - 1]));
    }
    steps[wanted]
}
