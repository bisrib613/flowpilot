// "Jenis konten": every content type the extension makes, in one place. Each type carries
//   label / desc / note : what the panel shows (Jenis screen, per-product chips, the note under the grid);
//   script              : how the text AI tells the story (structure per scene function, who talks, what is allowed);
//   talent(talent)      : the talent line of the script prompt;
//   rotate              : true = part of the automatic rotation (other videos of a product cycle through these);
//                         a type outside it is only made when chosen, and the other videos of that product keep it;
//   ok(facts, context)  : whether this product can carry the type (missing = always).
// The look of the clips (set, camera, light, people, voice, audio) is in stage.js; the facts-only, banned-words and
// product-context rules of script.js apply to every type.

const hasFact = (f, re) => (f && f.facts || []).some((x) => re.test(x.k + ' ' + x.v));
/**
 * Fashion and accessories only (Mirror Selfie): clothes, hijab, shoes, bags, hats, eyewear, jewelry, watches, belts.
 * Skincare, make-up and body care are worn on the body too, but they are not an outfit.
 */
const FASHION = /\b(fashion|pakaian|baju|daster|pajamas?|lingerie|kebaya|koko|batik|sendal|outfit|kaos|kaus|t-?shirt|kemeja|blouse|blus|atasan|bawahan|dress|gaun|gamis|tunik|rok|skirt|celana|jeans|kulot|legging|jaket|jacket|hoodie|sweater|cardigan|kardigan|outer|blazer|rompi|vest|setelan|piyama|hijab|kerudung|jilbab|pashmina|khimar|bergo|sepatu|sneakers?|sandal|heels|loafer|boots?|slip ?on|tas|bag|handbag|sling ?bag|totebag|tote|ransel|backpack|dompet|wallet|topi|cap|bucket hat|kacamata|sunglasses|eyewear|jam tangan|watch|kalung|necklace|gelang|bracelet|anting|earrings?|cincin|ring|perhiasan|jewelry|aksesoris|accessor\w*|scarf|syal|ikat pinggang|belt|kaus kaki|socks|outfit|ootd|clothing|apparel|shoes?|footwear)\b/i;
// a shoe rack, a hanger or a shoe cleaner only shares a word with an outfit
const NOT_FASHION = /\b(rak|lemari|gantungan|hanger|rack|cabinet|organizer|kotak|box|storage|pembersih|cleaner|semir|polish|deodorizer|setrika|mesin|lem|sikat|brush|skincare|serum|krim|cream|lotion|sabun|soap|makeup|make-up|lipstik|lipstick|bedak|parfum|perfume|deodoran|sunscreen|toner|masker|shampoo|sampo|obat|suplemen|vitamin)\b/i;
export const isFashion = (f, c) => {
  const t = [f && f.name, f && f.category, c && c.category, c && c.type, c && c.kind].filter(Boolean).join(' ');
  return FASHION.test(t) && !NOT_FASHION.test(t);
};
/** GRWM: things put on while getting ready (beauty, hair, scent, hijab); fashion counts through isFashion. */
const GRWM_RE = /\b(makeup|make-up|lipstik|lipstick|lip ?(tint|cream|matte|gloss)|bedak|cushion|foundation|maskara|mascara|eyeliner|eyeshadow|blush|concealer|primer|skincare|serum|toner|moisturi[sz]er|pelembab|sunscreen|sunblock|parfum|perfume|body ?mist|cologne|hijab|kerudung|jilbab|pashmina|bergo|catok|hair ?(dryer|serum|oil|mist)|sisir|deodoran|deodorant)\b/i;
const textOf = (f, c) => [f && f.name, f && f.category, c && c.category, c && c.type, c && c.kind].filter(Boolean).join(' ');
const handsTalent = (t) => (t === 'dna' ? 'the same saved person in every scene with a person' : 'hands only, no face');

export const ANGLE_INFO = {
  ugc: {
    label: 'UGC Produk', desc: 'orang biasa pakai produk, santai',
    note: 'UGC: direkam seperti pembeli biasa pakai HP di rumahnya sendiri, tidak rapi seperti iklan. Talent Orang (wajah): orangnya bicara langsung ke kamera HP (lip-sync, suara dari Flow). Tangan saja: VO dari luar layar.',
    script: 'UGC: an ordinary buyer films their own everyday use from their own point of view (the device filming is never in the picture), casual and unpolished. hook = the problem or the result already on screen; reveal = they pick up the product they use; bukti/poin = real use in their own home, one fact per scene, said over the shot that shows it; ragu (30 s or longer) = the doubt a buyer has, answered with a fact; no studio words, no sales talk, "kalian" at most once, no tutorial voice ("pertama", "langkah selanjutnya").',
    talent: (t) => (t === 'dna' ? 'the saved person films themself and talks straight into the lens, face shown' : 'hands only, no face, the buyer filming their own hands'),
    rotate: false
  },
  demo: {
    label: 'Product Demo', desc: 'cara kerja & fitur step-by-step',
    note: 'Demo: tiap scene satu langkah atau satu fitur dari data produk, urut seperti pembeli memakainya. Teks layar = nama langkah.',
    script: 'product demo, step by step: every scene is ONE step or ONE feature from the facts, in the order a buyer uses it (take out or set up → use → the result of normal use). The first shot already has the product in the hand and working at its real place (or the finished result first, then how it was made); the last step may be the product rinsed or put away. The vo says what the step is and why it matters, plainly; screen text names the step with its number ("1. Buka tutup", "2. Semprot sekali"). One action per clip.',
    talent: handsTalent, rotate: true,
    ok: (f) => hasFact(f, /cara pakai|pemakaian|tekan|putar|semprot|oles|isi ulang|charge|nyala/i)
  },
  review: {
    label: 'Review Produk', desc: 'kelebihan + jawab keraguan pembeli',
    note: 'Review: kelebihan dari data produk dan satu keraguan pembeli yang dijawab dengan fakta, ditutup rekomendasi untuk siapa produk ini paling pas. Tidak menjelekkan produk. Talent Orang (wajah): reviewer bicara ke kamera (lip-sync).',
    script: 'honest review: the reviewer has used it and gives a verdict. hook = the verdict in a few words or the question buyers ask before buying, said over the product in use in its real situation (in the bag, on the clothes, on the counter); reveal = the product named, with the box and what came in it; poin = at most 2 pros from the facts, each shown; ragu (videos of 30 s or more): the question buyers ask before checking out (size, how it is used, how long it lasts, who it fits) answered by the reviewer with the fact that settles it, so the verdict stays a recommendation; the weakness field holds that doubt and answer; the last scene before the closing says who it suits best. The reviewer talks like telling a friend what they found after using it, in first person ("aku pakai buat ..."), never "kali ini aku mau review", "langsung aja", "tanpa basa-basi" or a score out of 10.',
    talent: (t) => (t === 'dna' ? 'the saved person reviews it talking to the camera, face shown' : 'hands only, no face'),
    rotate: false
  },
  unboxing: {
    label: 'Unboxing', desc: 'buka paket + kesan pertama',
    note: 'Unboxing: paket kiriman (plastik paket atau kardus berlakban, label polos) di meja → paket dibuka (cutter menyusuri lakban atau plastik ditarik) → isi diangkat dari bungkusnya → produk diperlihatkan utuh di tangan → dicoba sekali. Lalu kesan pertama soal ukuran, bahan, tampilan.',
    script: 'unboxing and first impression, in this order across the scenes: hook = the shipping parcel as it arrived (a plastic mailer bag or a taped box, plain label, no logo) on a desk or the floor, picked up or set down; then the parcel is opened in one slow motion (a box cutter slides along the tape, or the mailer bag is pulled open); then what is inside is lifted out of its wrapping (bubble wrap, inner box, plastic) one item at a time as listed in the facts; then the product itself shown whole in the hand, turned once; then one first use or a close look; the closing shot = the product next to its opened parcel. Hands only, the same desk in every shot. Never start with the product already out of the parcel; the first impression is only what the facts support and a hand can see or feel (size, material, how it looks); no claim of results yet. ragu = the size or what is in the package, said as a plus ("segini, muat di laci").',
    talent: handsTalent, rotate: true,
    ok: (f) => hasFact(f, /isi paket|kelengkapan|package/i)
  },
  haul: {
    label: 'Haul', desc: 'produk ini sorotan dari belanjaan',
    note: 'Haul: produk ini jadi sorotan di antara belanjaan. Barang lain hanya kantong dan paket polos tanpa merek dan tidak dibahas, karena data yang ada hanya untuk produk ini.',
    script: 'haul: the buyer shows what they just bought and THIS product is the highlight. Other items are only plain unbranded bags and parcels in the background: never named, described, priced or claimed (the facts only cover this product). hook = the parcels on screen, opened; reveal = this product lifted out first; bukti/poin = this product only, one fact per scene; ragu = an honest note about it.',
    talent: handsTalent, rotate: false
  },
  listicle: {
    label: 'Listicle', desc: '"N alasan / N cara pakai" produk ini',
    note: 'Listicle: "3 alasan aku stok ini" atau "3 cara pakai", semua tentang produk ini. Tidak membuat ranking "top 5 produk terbaik" berisi merek lain, karena faktanya tidak ada.',
    script: 'listicle about THIS product only: "N alasan / N hal / N cara pakai", N = the number of benefit scenes (2-4). hook announces the list ("3 alasan aku stok ini"); every bukti/poin scene is one numbered item from the facts and its screen text starts with its number ("1. Gak licin"); ragu is the last item, honest. Never a ranking of other products or brands, never "terbaik" or "nomor 1".',
    talent: handsTalent, rotate: false
  },
  versus: {
    label: 'Comparison / VS', desc: 'produk ini vs cara lama, tanpa merek lain',
    note: 'VS: produk ini dibandingkan dengan cara lama atau barang biasa tanpa merek (misalnya sabun biasa, sepatu ditumpuk di lantai). Tidak menyebut merek atau toko lain.',
    script: 'comparison: this product against the usual way or a plain generic alternative ("pakai sabun biasa", "ditumpuk di lantai"), never a named brand, seller or another branded product. Scenes alternate: the old way (showsProduct false, the problem in CONTEXT) then this product doing the same job, as separate shots with a hard cut; screen text "Cara lama" / "Pakai ini" or a short label. Only differences the facts and CONTEXT support; ragu = where the old way is still fine or what this product needs.',
    talent: handsTalent, rotate: false
  },
  masalah: {
    label: 'Problem → Solution', desc: 'masalah sehari-hari, produk solusinya',
    note: 'Problem → Solution: dibuka dengan masalah sehari-hari yang diselesaikan produk, lalu produk menyelesaikannya.',
    script: 'problem to solution, never straight to the product: hook = the everyday problem as it happens at home, one concrete moment (when, where, what goes wrong), never the product name; then one scene with fn "poin" = why it keeps happening or what people usually try that does not really fix it, plain everyday words, no number unless it is in FACTS or CONTEXT; reveal = only now the product, as what the speaker uses now, picked up; bukti = it doing the job once, one fact from FACTS, in the SAME place where the problem was shown (the same porch, drawer or shelf), ending on that place fixed; ragu = the doubt people have before buying, answered from the facts. Never "solusinya adalah", never a list of features in one line.',
    talent: handsTalent, rotate: true,
    ok: (f) => hasFact(f, /fitur|fungsi|untuk|mencegah|membantu|praktis/i) || (f && f.facts || []).length >= 3
  },
  beforeafter: {
    label: 'Before / After', desc: 'kondisi sebelum vs sesudah, 2 shot',
    note: 'Before / After: kondisi sebelum dan sesudah jadi dua shot terpisah dengan potongan, bukan berubah di dalam satu shot. Hanya untuk produk yang hasilnya terlihat di barang atau ruangan, tidak untuk hasil di kulit, badan atau kesehatan.',
    script: 'before / after: the BEFORE state (the problem in CONTEXT) and the AFTER state (the result in CONTEXT) are SEPARATE scenes joined by a hard cut, the same framing, never a change happening inside one shot. hook = the before state; reveal = the product; bukti = the product used once; poin = the after state as normal use gives it, no exaggeration, no time or number not in the facts; ragu = honest. Screen text "Sebelum" / "Sesudah" or a short label. Never a body, skin, weight or health result.',
    talent: handsTalent, rotate: false,
    ok: (f, c) => !!(c && c.problem && c.result && !c.sensitive && !c.body && !(c.never || []).some((n) => /before|sebelum/i.test(n)))
  },
  asmr: {
    label: 'ASMR Produk', desc: 'unboxing paket + suara produk, tanpa suara orang',
    note: 'ASMR (pola video ASMR unboxing di TikTok): hanya tangan, kamera dari atas atau POV, meja/lantai rapi warna netral. Paket dibuka pelan (cutter menyusuri lakban, plastik paket, kardus, bubble wrap), produk diangkat, lalu suara produknya sendiri (buka tutup, tekan, usap). Tanpa voice, tanpa bicara, tanpa bisikan, tanpa musik; teks layar pendek.',
    script: 'ASMR unboxing (how real ASMR unboxing videos are made): hands only, the camera looks down from above or over the shoulder, a tidy desk or floor in calm neutral tones, every motion slow so each sound is clear. Order: the shipping package as it arrived (mailer bag or taped box); a box cutter slides slowly along the tape or the mailer bag is peeled open, the flaps lifted; the inner wrap (bubble wrap, tissue, plastic sleeve) is pulled away; the product is lifted out and turned once close to the camera; then the product makes its own small sounds from the allowed actions (a cap, a click, a zip, a press, fabric rubbing); the closing shot lays it neatly next to its packaging. There is NO voice at all: nobody talks or whispers, no voice-over, no music, every vo is EMPTY (the closing too); screen text is short (2-4 words), the first one says it is an ASMR unboxing, the facts go in the others.',
    talent: handsTalent, rotate: false
  },
  interview: {
    label: 'Street Interview', desc: 'tanya-jawab di jalan, bicara ke kamera',
    note: 'Street interview: pewawancara dengan mik genggam menghentikan orang yang lewat dan memakai produk ini. Narasumber orang biasa, bukan ahli. Wajah dibuat AI dan bicara lip-sync, jadi suaranya selalu dari klip Flow. Talent Orang (wajah) dipakai untuk narasumber.',
    script: 'street interview: an interviewer with a handheld microphone stops a passer-by on a city sidewalk who uses this product. The INTERVIEWER asks short, specific questions about what the respondent has with them (at most 8 words, about this item, its use or their day; never "boleh minta waktunya", "apa pendapat kamu tentang", "bisa ceritakan sedikit", "terima kasih atas waktunya") and says the closing; the RESPONDENT is an ordinary user (the SPEAKER in CONTEXT, never a doctor, expert, seller or brand staff) and answers from their own use in short spoken answers, sometimes starting mid-thought, showing the product they have with them. The next question picks up a word from the last answer. hook = the interviewer\'s question; reveal = the respondent shows and names it; bukti/poin = one fact per answer, about what they hold or show right then; ragu = asked the doubt people have before buying, answered with a fact on the product side. Every scene has "speaker": "pewawancara" or "narasumber".',
    talent: () => 'two people on camera (interviewer and passer-by), faces shown, they speak the lines',
    rotate: false
  },
  ads: {
    label: 'Ads Commercial', desc: 'iklan sinematik gaya brand',
    note: 'Ads: video sinematik rapi dengan narator di luar layar, kamera bergerak pelan, set bersih. Klaim tetap hanya dari data produk: tanpa "terbaik"/"nomor 1" dan tanpa slogan buatan.',
    script: 'cinematic commercial: a polished ad with a warm narrator off-screen, short confident lines, slow camera moves, a clean art-directed set. hook = the everyday problem in one striking image; reveal = a hero shot of the product; bukti/poin = one fact per shot, shown in action; ragu = who it is for; claims only from the facts, no superlatives (terbaik, nomor 1, paling), no made-up slogan; screen text = a 2-4 word tagline per scene.',
    talent: handsTalent, rotate: false
  },
  showcase: {
    label: 'Aesthetic Showcase', desc: 'produk ditata cantik, tangan menyentuh dan memakai sekali',
    note: 'Showcase: produk di meja yang ditata satu warna atau tema → makro bagian dan tekstur → tangan menyentuh atau menekan satu bagian → dipakai sekali. Hanya tangan, tanpa wajah atau badan, apa pun setelan talent.',
    script: 'aesthetic showcase (as real yellow-basket showcase videos are made): hands only, never a face or a body. The product on a styled surface in one colour or theme (leaf shadow, water, a tidy desk): first a macro of the product, then its parts and texture up close, then a hand touches or presses one part, then it is used once by the hands; slow camera, cuts of 1-4 seconds, the details in the facts. Never a messy room, never a shaky camera. vo is a soft calm line of at most 8 words per scene.',
    talent: () => 'hands only (no face, no body), the product is the subject',
    rotate: false
  },
  detail: {
    label: 'Detail ukuran', desc: 'bahan, ukuran dari dekat',
    note: 'Detail: bahan, ukuran dan kapasitas dari data produk diperlihatkan dari dekat.',
    script: 'material and size details, told by someone checking it in their hands: hook = the question buyers have about its real size or material ("Aslinya segede apa sih?"), never the product name; reveal = the product whole, next to one everyday object for scale (a phone, a hand, a mug); bukti/poin = one detail from FACTS per close-up (material, size, capacity), each said as what it means in daily use, never only the number; ragu = the size or material doubt answered from FACTS. Only sizes and materials that are in FACTS.',
    talent: handsTalent, rotate: true,
    ok: (f) => hasFact(f, /ukuran|dimensi|bahan|material|berat|kapasitas|liter|ml|cm/i)
  },
  pov: {
    label: 'POV pakai', desc: 'dipakai di ruang/badan',
    note: 'POV: sudut pandang orang yang memakai atau mengenakan produk di ruangan atau badannya.',
    script: 'POV of using or wearing it: the camera is the user\'s own eyes, in ONE real room (or on the body) for the whole video. hook = the place or the problem seen from the user\'s eyes, never the product name; reveal = the user\'s hands reach for the product; bukti/poin = it in use, one fact from FACTS per scene, said as what the user notices while using it; ragu = the doubt before buying, answered from the facts. The same room, light and furniture in every scene.',
    talent: handsTalent, rotate: true,
    ok: (f) => /baju|kaos|celana|gamis|dress|tas|sepatu|sandal|jam|kacamata|hijab|kerudung|dekor|hiasan|lampu/i.test((f && f.name) || '')
  },
  tangan: {
    label: 'Tangan saja', desc: 'tanpa wajah',
    note: 'Tangan saja: hanya tangan yang terlihat, tanpa wajah.',
    script: 'hands only, no face: the hands tell the story in ONE place for the whole video. hook = the hands meet the everyday problem (a spill, a tangle, a stain), never the product name; reveal = the hands pick up the product; bukti/poin = one use or detail from FACTS per scene, the hands doing it once; ragu = the doubt before buying, answered with the hands showing the fact. The vo says what the hands are doing or showing right then, never a product description.',
    talent: () => 'hands only, no face', rotate: true
  },
  podcast: {
    label: 'Podcast produk', desc: 'penanya + host yang menjawab, bicara ke kamera',
    note: 'Podcast: dua orang di meja podcast. Penanya membuka dengan pertanyaan atau "katanya …" yang banyak dipercaya orang, host (tokoh utama, Talent Orang (wajah)) menjawab dari pengalamannya, meluruskan, lalu baru menyarankan produknya. Penanya dibuat sebagai character sheet sendiri di awal video, jadi wajah kedua orang sama di semua klip. Suara selalu dari klip Flow (lip-sync).',
    script: 'product podcast that sounds like two people really talking, not an ad. Two speakers: "penanya" (the asker: asks what ordinary people wonder, never sells, never names or recommends the product, never praises it) and "host" (the main character, the SPEAKER in CONTEXT: an ordinary experienced user, never a doctor, expert, seller or brand staff; answers from their own experience and is the only one who names and recommends the product). ORDER (this angle sets its own order): hook = the PENANYA asks ONE real question: a common belief or habit people try at home ("Katanya kalau nyuci baju pakai air garam sama air panas itu bagus, ya?"), a small worry, or "kenapa X sih?"; never the product, never a show opening ("halo semuanya", "selamat datang", "hari ini kita bahas"); vary the opener shape from video to video; then 1-2 scenes with fn "poin" where the HOST answers that belief honestly: first what is true in it or why people do it ("Iya, banyak laundry yang gitu"), then why it is not the best way, with the plain everyday reason (what goes wrong, what it costs), common knowledge said without numbers unless a number is in FACTS or CONTEXT, never a medical or growth promise; the penanya may react with one short follow-up question that picks up a word from the answer ("Rapuh gimana?"), never an empty "Oh, gitu?" or "Wah, menarik"; reveal = only now the HOST says what they use instead for the real problem, naming the product in their own words and picking it up from the desk ("Aku sih saranin pakai [produk] buat ngilangin noda kuning"); with 5 or more scenes the product is never named before scene 3, with 3-4 scenes never in scene 1; bukti = the host says why it helps, one concrete fact from FACTS (an ingredient, a size, how it is used), a seller claim said as the seller\'s; ragu = the PENANYA asks the doubt people have before buying and the HOST answers it from the facts; cta = the HOST closes casually. Each line answers the line before it, the way people talk: it picks up a word from the last line; at most two lines start with the same word; never a brochure sentence, never a list of features strung with commas, never praise of the question ("pertanyaan bagus"). Example of the SHAPE only (never copy these words), a laundry soap: penanya "Katanya nyuci baju pakai air garam sama air panas itu bagus, ya?" / host "Iya, banyak laundry yang gitu. Tapi aku gak saranin, kainnya cepet rapuh." / penanya "Terus noda kuning di kerah gimana?" / host "Aku pakai sabun ini, ada [zat dari FACTS]-nya." Actions happen at the desk (talking with the hands, the host picking up the product, showing the label); the camera stays still. Every scene has "speaker": "penanya" or "host".',
    talent: (t) => 'two people on camera at the podcast desk, faces shown, they speak the lines: the host (' + (t === 'dna' ? 'the saved person' : 'the SPEAKER in CONTEXT') + ') answers, the penanya asks',
    rotate: false
  },
  mirror: {
    label: 'Mirror Selfie Outfit', desc: 'OOTD di depan cermin, satu pose tiap klip',
    note: 'Mirror Selfie: khusus fashion dan aksesoris. Satu orang memotret diri di cermin tinggi, HP di depan wajah (wajah tertutup; Talent Orang (wajah): HP setinggi dada, wajahnya terlihat). Tiap scene satu pose, berganti lewat potongan: pose percaya diri, setengah putar, mendekat ke cermin untuk detail, pose khusus barangnya. VO pendek santai, musik yang membawa.',
    script: 'mirror selfie outfit (OOTD): one person films themself in a tall full-length mirror with the phone held up in front of the face, wearing THIS product as part of a simple matching outfit. Each scene is ONE pose, with a hard cut to the next pose on the beat; the room, the mirror and the outfit stay the same. the moves come from "choreo" in the user message: one beat per scene in order (a move that shows THIS item, an expression, a free-hand gesture), never the same move twice; the reveal line names the product, one fact from FACTS per line (size, material, how it fits), ragu = who it fits best or the size to pick, from FACTS. vo is a short relaxed voice-over (at most 10 words per line), never a sales pitch; the music carries the clip. Never show changing clothes, a second person, other brand logos, or the face without the phone in front of it (unless the saved character is used).',
    talent: (t) => (t === 'dna' ? 'the saved person in a full-length mirror, the phone held at chest height, face visible, full outfit shown' : 'one person in a full-length mirror, the phone held in front of the face (face hidden), full outfit shown'),
    rotate: false,
    ok: (f, c) => isFashion(f, c)
  },
  // fashion forms of real "racun shopee" videos (TikTok research 2026-12: 0 of 29 were mirror selfies)
  tryon: {
    label: 'Try-on', desc: 'pegang produk ke kamera, lalu dipakai',
    note: 'Try-on: khusus fashion. HP di depan orangnya (bukan cermin). Klip pertama produk diangkat ke kamera, lalu dipakai di tempat yang sama: putar badan, satu bagian didekatkan ke kamera (kerah, lengan, kantong, resleting), bahan dari dekat, varian lain. Ganti baju lewat potongan. Default musik + teks layar tanpa VO (Pengaturan → Jenis video).',
    script: 'try-on: one person at home filmed from the front at chest height (not a mirror; the camera itself is never in the picture). hook = the person holds THIS product up to the camera (folded or on its hanger) before wearing it, with screen text; the next shots: the person wearing it in the same spot, one thing per shot: a turn to the side, one part pulled toward the camera (collar, sleeve, hem, pocket or fastening from FACTS or the photos), the fabric up close, sitting down and standing up so the fit shows, the back turned to the camera once; the camera never moves and the spot never changes between shots; when FACTS list colour or model variants, a later shot shows another variant worn; the change of clothes is always on the cut, never on camera; last shot: the full look, the person still moving. Talk (when there is talk): it names the product at once (with the price when SALES give it), then says each part as it is shown, short lines, the music carries the rest. The screen text names the product, each part or each variant for a muted viewer.',
    talent: (t) => (t === 'dna' ? 'the saved person facing the camera view, face shown, the whole outfit in view' : 'one person facing the camera view, framed from the neck down (the face never shows), the whole outfit in view'),
    rotate: false,
    ok: (f, c) => isFashion(f, c)
  },
  flatlay: {
    label: 'Flat lay tangan', desc: 'dari atas, tangan buka dan tunjuk detail',
    note: 'Flat lay: khusus fashion. Produk di kasur atau lantai, kamera tegak lurus dari atas, hanya tangan. Tangan membuka produk lalu menunjukkan bagian per bagian (kerah, lengan, resleting, kantong, bahan, sol, tali), diakhiri produk terlipat rapi. Default musik + teks layar tanpa VO.',
    script: 'flat lay: THIS product seen from straight above on a made bed or a light floor, only hands in frame. hook = in the first second the hands drop, unfold or take THIS product out of its plastic onto the surface, with screen text; the next shots go part by part as the hands show them: the collar or neckline, the sleeve or strap, the front fastening, the pocket, the fabric pinched and stretched, the sole or the inside, the label or size tag (only parts in FACTS or the photos); when FACTS list variants, the variants laid side by side; last shot: the product folded neatly or laid out whole. Talk (when there is talk): part by part as each one is shown, with the price once early when SALES give it. The screen text names each part for a muted viewer.',
    talent: () => 'hands only, seen from straight above, no face',
    rotate: false,
    ok: (f, c) => isFashion(f, c)
  },
  seminar: {
    label: 'Seminar produk', desc: 'pembicara demo ke peserta',
    note: 'Seminar: satu pembicara memperagakan produk di meja demo di depan peserta. Bukan seminar kesehatan atau acara jualan. Wajah dibuat AI dan bicara lip-sync, jadi suaranya selalu dari klip Flow. Talent Orang (wajah) dipakai untuk pembicara.',
    script: 'product seminar: a presenter (the SPEAKER in CONTEXT, an ordinary experienced user, never a doctor, expert, seller or brand staff; not a medical or sales event) shows the product to a small seated audience in a workshop room, with a live demo at the table. the presenter talks like showing neighbours something useful, not like an MC: never "selamat pagi semuanya", "bapak ibu sekalian", "hari ini kita akan membahas", "pada kesempatan ini". hook = the presenter asks the room one concrete question about their home or routine (vary the wording from video to video); reveal = the presenter lifts the product and names it; bukti = a live demo at the demo table, one action; poin = one fact per scene told to the room; ragu = a common audience question answered honestly from the facts. No text, slides or numbers on the screen behind. Every scene has "speaker": "pembicara".',
    talent: () => 'one presenter on camera, face shown, speaks the lines to the audience',
    rotate: false
  },
  // formats of real affiliate accounts on TikTok (research 2026-12-21, videos with "link di bio no …", Paid partnership or a
  // product link): GRWM (paid-partnership beauty posts), Balas komentar ("Balas @…" replies), Spill singkat (9-second loops with a
  // white caption bar on top, 12 million views). Concepts seen only on tips or brand accounts (CGI, day in my life) are left out.
  grwm: {
    label: 'GRWM', desc: 'siap-siap pergi, produk jadi salah satu langkah',
    note: 'GRWM (Get Ready With Me): satu orang bersiap-siap pergi (kerja, kuliah, kondangan) sambil ngobrol ke kamera. Produk ini jadi salah satu langkahnya dan paling lama disorot. Barang lain di meja rias tanpa merek yang terbaca. Untuk makeup, skincare, hijab, parfum, perawatan rambut dan fashion.',
    script: 'GRWM (get ready with me): one person gets ready for one real reason to go out (work, campus, a wedding, a weekend outing) at a vanity at home, chatting to the camera like to a friend while doing each step. hook = where they are going and how much time is left ("Setengah jam lagi berangkat kondangan"), never the product name; the next scenes are the steps of getting ready in their real order and THIS product is one of them, the longest one: reveal = the step where THIS product is picked up and named; bukti = it applied or worn on camera, one fact from FACTS said while doing it; poin = the next step or the look coming together, THIS product still in view; ragu = the honest doubt (shade, size, scent, who it suits), answered from FACTS; cta = the finished look, ready to leave. Other items of the routine are plain and unbranded, never named, never the focus. Only results the facts support, never a skin, body or health claim.',
    talent: (t) => (t === 'dna' ? 'the saved person at the vanity, face shown, getting ready and chatting to the camera' : 'one person at a vanity, framed from the chin down so the face never shows, the hands doing each step'),
    rotate: false,
    ok: (f, c) => isFashion(f, c) || GRWM_RE.test(textOf(f, c))
  },
  balaskomen: {
    label: 'Balas komentar', desc: 'jawab pertanyaan pembeli yang tampil di layar',
    note: 'Balas komentar: dibuka dengan teks layar berbentuk komentar berisi satu pertanyaan yang biasa ditanya pembeli soal produk ini, lalu dijawab sambil diperlihatkan. Tanpa nama akun, tanpa @ dan tanpa foto profil buatan; pertanyaannya diambil dari keraguan pembeli di data produk.',
    script: 'reply to a comment: the video answers ONE question buyers really ask about this kind of product (the doubt in CONTEXT or a fact buyers check: size, material, capacity, how long it lasts, whether it fits something). hook = the question itself, short and casual like a comment ("Kak, ini muat buat galon gak?"); its screen text is the same question with no username, no @, no account name; the hook vo reacts to it ("Ada yang nanya, ...") and never invents who asked; reveal = the product shown while the answer starts; bukti = the answer proven on camera, one fact from FACTS; poin = a second detail from FACTS that also answers it; ragu = the honest limit (what it does not fit or do); cta = the short answer said once more. Never a made-up viewer name, never a comment or like count.',
    talent: handsTalent, rotate: false
  },
  spill: {
    label: 'Spill singkat', desc: 'klip ±10 detik, teks reaksi di bar putih atas, tanpa VO',
    note: 'Spill singkat (pola akun affiliator "spill disini: link di bio no …"): satu klip pendek produk dipegang dan diperlihatkan dari dekat, di atasnya bar putih berisi satu kalimat reaksi santai. Tanpa VO, musik yang membawa. Paling pas di durasi 10 detik. Bar putih dipakai otomatis untuk jenis ini.',
    script: 'spill singkat (the short "spill" loops of affiliate accounts): one short loop of THIS product in the hands, close to the camera, in one spot at home; no talk at all, the music carries it. hook = ONE casual reaction line as screen text, the way a friend texts about something they just found ("Lucu banget plisss, bestie yuk couplean"), at most 9 words, never a sales word (promo, diskon, murah banget, wajib beli); the next shots stay on the same product in the same spot: the hands turn it, open or press it once, show the part that makes it worth having; screen text only in the hook; every vo is empty. Only what the facts and the photos show.',
    talent: handsTalent, rotate: false
  }
};

/** Every content type key, in the order the panel shows them (the user's list first, then the extra visual types). */
export const ANGLE_KEYS = Object.keys(ANGLE_INFO);

// ---------------------------------------------------------------- sudut konten (one per video of a product)
// A product has 5-7 formats, a product with 10-30 videos needs more: every video after the first also gets its own
// sudut (what the video is about), so no two videos of one product share format + sudut and the brain gets a new
// story to tell. Facts only, as everywhere: a sudut never invents a result, a price or a person.
export const FOCUS = [
  ['masalah', 'Masalah harian', 'the one everyday problem this product ends: the moment before it, then the same moment with it'],
  ['ragu', 'Keraguan pembeli', 'the main doubt a buyer has before checkout, said in the first seconds and settled with a fact'],
  ['detail', 'Detail yang terlewat', 'one detail most buyers miss (material, finish, a part, a size), shown up close and why it matters'],
  ['pemula', 'Pertama kali pakai', 'the very first time using it: how quickly it works without a manual'],
  ['ganti', 'Ganti barang lama', 'it replaced the old thing the speaker used before (no brand named, the old one is never mocked)'],
  ['seminggu', 'Setelah dipakai rutin', 'what stayed after using it every day for a while (only what the facts support, no made-up results)'],
  ['orangrumah', 'Orang rumah ikut pakai', 'who else in a home can use it too, said to the viewer ("kalau di rumah kalian ..."); never a made-up relative who reacted, asked or borrowed it'],
  ['tempat', 'Satu tempat khusus', 'the product in one specific place (kos, kantor, mobil, dapur, kamar anak, teras) that fits its use'],
  ['ukuran', 'Ukuran dibanding benda sehari-hari', 'its size or capacity shown next to an everyday object so the viewer gets it at a glance (facts only)'],
  ['rutinitas', 'Bagian dari rutinitas', 'where it sits in a daily routine, step by step, morning or evening'],
  ['carapakai', 'Cara pakai 3 langkah', 'how to use it in three short steps, each step one scene'],
  ['salahpakai', 'Salah kaprah', 'a common wrong way people use or choose this kind of product, then the right way with this one'],
  ['alasan', 'Kenapa pilih yang ini', 'the reason the speaker picked this one when checking out among many similar ones (facts only)'],
  ['hadiah', 'Buat orang lain', 'a gift idea for someone (a parent, a partner, a friend, a child), said to the viewer, with the fact that makes it suit them; never a made-up reaction of that person'],
  ['hemat', 'Hemat waktu atau tempat', 'the time, effort or space it saves in a normal day (never a price unless the SALES block gives one)'],
  ['cuaca', 'Musim hujan atau panas', 'the product on a rainy or a hot day, when it matters more (only where its use fits)'],
  ['pertanyaan', 'Pertanyaan yang sering ditanya', 'one question people keep asking about this kind of product, answered with a fact'],
  ['perawatan', 'Cara merawat', 'how to clean, store or look after it so it lasts (facts only, nothing invented)'],
  ['buru', 'Saat buru-buru', 'a rushed moment (late, guests coming, leaving the house) and how it helps'],
  ['tamu', 'Ada tamu datang', 'the home or the person looks ready when someone visits'],
  ['kerja', 'Di sela kerja atau sekolah', 'during work, college or school hours: a desk, a bag, a break'],
  ['bepergian', 'Dibawa bepergian', 'taken along on a trip, mudik, or a day out (only where it can be carried)'],
  ['paket', 'Kesan pertama paket dibuka', 'the first look when the parcel is opened: what is inside and how it feels in the hand'],
  ['varian', 'Pilihan warna atau varian', 'the colours, sizes or variants in the facts, and which one the speaker picked and why'],
  ['padu', 'Dipadukan dengan barang lain', 'used together with things the speaker already owns'],
  ['santai', 'Akhir pekan santai', 'a slow weekend moment at home with it'],
  ['rapi', 'Bikin lebih rapi', 'the place, the bag or the look gets neater with it'],
  ['tekstur', 'Suara dan tekstur', 'the sound, the touch and the texture when it is used, up close'],
  ['teman', 'Rekomendasi buat teman', 'said to a viewer who is looking for this kind of thing (kalian), why this one; never a made-up friend'],
  ['kebiasaan', 'Kebiasaan kecil yang berubah', 'one small daily habit that changed since having it'],
  ['cekdulu', 'Yang dicek sebelum beli', 'the two or three things to check before buying this kind of product, and how this one meets them'],
  ['darurat', 'Saat mendadak butuh', 'a sudden moment when it is needed right away']
];
export const focusOf = (k) => FOCUS.find((f) => f[0] === k) || null;

/**
 * The next video of a product: format and sudut. Unused formats first, then the least used; the sudut is one no other
 * video of the product used, and when all are used one never paired with that format, so format + sudut is new.
 * fam = the product's videos so far ({ angle, alt: the angle its script wrote, focus }). → { angle, focus }
 */
export function nextAngle(angles, fam) {
  const count = (a) => fam.filter((x) => x.angle === a || x.alt === a).length;
  const angle = angles.slice().sort((a, z) => count(a) - count(z))[0];
  const usedF = new Set(fam.map((x) => x.focus).filter(Boolean));
  const pair = new Set(fam.map((x) => x.angle + '|' + (x.focus || '')));
  const free = FOCUS.find((f) => !usedF.has(f[0])) || FOCUS.find((f) => !pair.has(angle + '|' + f[0])) || FOCUS[fam.length % FOCUS.length];
  return { angle, focus: free[0] };
}
/** Types of the automatic rotation, in the order they are tried (the order the extension always used). */
export const ROTATE = ['masalah', 'demo', 'unboxing', 'detail', 'pov', 'tangan'];
export const isRotating = (a) => ROTATE.includes(a);
export const angleLabel = (a) => (ANGLE_INFO[a] ? ANGLE_INFO[a].label : a);

/** Words in a TXT file's angle column → the type key. */
const ALIAS = {
  ugc: 'ugc', 'ugc produk': 'ugc', santai: 'ugc',
  demo: 'demo', 'product demo': 'demo', tutorial: 'demo',
  review: 'review', ulasan: 'review', 'review produk': 'review',
  unboxing: 'unboxing', unbox: 'unboxing',
  haul: 'haul',
  listicle: 'listicle', list: 'listicle', top: 'listicle', rekomendasi: 'listicle',
  versus: 'versus', vs: 'versus', comparison: 'versus', banding: 'versus', perbandingan: 'versus',
  masalah: 'masalah', problem: 'masalah', solusi: 'masalah',
  beforeafter: 'beforeafter', 'before/after': 'beforeafter', 'before after': 'beforeafter', sebelumsesudah: 'beforeafter',
  asmr: 'asmr',
  interview: 'interview', 'street interview': 'interview', wawancara: 'interview',
  ads: 'ads', iklan: 'ads', commercial: 'ads', komersial: 'ads',
  showcase: 'showcase', aesthetic: 'showcase', estetik: 'showcase',
  detail: 'detail', pov: 'pov', tangan: 'tangan', podcast: 'podcast', seminar: 'seminar',
  mirror: 'mirror', 'mirror selfie': 'mirror', ootd: 'mirror', cermin: 'mirror', 'selfie cermin': 'mirror',
  grwm: 'grwm', 'get ready with me': 'grwm', 'siap siap': 'grwm',
  balaskomen: 'balaskomen', 'balas komentar': 'balaskomen', 'balas komen': 'balaskomen', 'reply komentar': 'balaskomen', 'jawab komen': 'balaskomen',
  spill: 'spill', 'spill singkat': 'spill', 'spill link bio': 'spill'
};
export const angleOf = (word) => ALIAS[String(word || '').toLowerCase().trim()] || '';

/** The angle line of the script prompt. */
export const angleScript = (a) => (ANGLE_INFO[a] ? ANGLE_INFO[a].script : '');
/** The talent line of the script prompt. */
export const angleTalent = (a, talent) => (ANGLE_INFO[a] ? ANGLE_INFO[a].talent(talent) : handsTalent(talent));

/** Types this product can carry: the rotation ones it fits first (the first is the default), then every chosen-only
 * type it fits. context: the product context (Before / After needs its problem and result). */
export function anglesFor(f, c) {
  const fits = (a) => !ANGLE_INFO[a].ok || ANGLE_INFO[a].ok(f, c);
  return ROTATE.filter(fits).concat(ANGLE_KEYS.filter((a) => !isRotating(a) && fits(a)));
}

// ---------------------------------------------------------------- format per product category (setting "Otomatis")
// The recommendation table: the product category picks the content types, in priority order (the affiliate priority
// first, then the rest of the category's list). On "Otomatis" the first one the product can carry is video 1, the next
// videos of that product rotate through the rest. Specific categories come before broad ones (hijab before baju,
// aksesori HP before aksesori, alat dapur before peralatan rumah). Text = product name + category + context.
export const CATEGORY_FORMATS = [
  { k: 'aksesorihp', label: 'Aksesori HP', re: /\b(case hp|casing|softcase|hardcase|anti ?gores|tempered|screen protector|charger|kabel data|cable|powerbank|power bank|holder hp|phone holder|tripod|ring light|tongsis|selfie stick|earphone|headset|tws|earbuds?)\b/i, f: ['detail', 'demo', 'unboxing', 'ugc', 'versus', 'showcase', 'balaskomen', 'spill'] },
  { k: 'komputer', label: 'Komputer & perlengkapan kerja', re: /\b(laptop|notebook|keyboard|mouse|monitor|webcam|printer|flashdisk|ssd|hdd|harddisk|router|stand laptop|meja kerja|kursi kerja|kursi gaming|mousepad)\b/i, f: ['demo', 'detail', 'review', 'versus', 'listicle', 'balaskomen'] },
  { k: 'gadget', label: 'Gadget & elektronik', re: /\b(hp|handphone|smartphone|tablet|ipad|smartwatch|speaker|bluetooth|kamera|camera|proyektor|projector|tv|televisi|elektronik|gadget|drone|console|konsol)\b/i, f: ['demo', 'unboxing', 'detail', 'review', 'versus', 'listicle', 'balaskomen'] },
  { k: 'hijab', label: 'Hijab & kerudung', re: /\b(hijab|kerudung|jilbab|pashmina|khimar|bergo|ciput|inner hijab|bawal)\b/i, f: ['ugc', 'tryon', 'detail', 'flatlay', 'haul', 'showcase', 'mirror', 'grwm'] },
  { k: 'sepatu', label: 'Sepatu & sandal', re: /\b(sepatu|sandal|sendal|sneakers?|heels|flat ?shoes|loafers?|slip ?on|boots?|selop|shoes?)\b/i, f: ['flatlay', 'unboxing', 'tryon', 'detail', 'ugc', 'showcase', 'demo', 'mirror'], skip: /\b(rak|lemari|semir|pembersih|cleaner|kotak|box)\b/i },
  { k: 'tas', label: 'Tas & dompet', re: /\b(tas|dompet|wallet|backpack|ransel|sling ?bag|tote ?bag|handbag|clutch|pouch|waist ?bag|bag)\b/i, f: ['flatlay', 'detail', 'tryon', 'ugc', 'showcase', 'unboxing', 'mirror', 'spill'], skip: /\b(tas bayi|diaper bag|organizer|gantungan)\b/i },
  { k: 'aksesori', label: 'Jam tangan & aksesori', re: /\b(jam tangan|arloji|watch|kalung|gelang|cincin|anting|bros|jepit rambut|ikat pinggang|sabuk|belt|kacamata|topi|perhiasan|aksesoris?|accessor(y|ies))\b/i, f: ['detail', 'showcase', 'ugc', 'unboxing', 'spill'] },
  { k: 'parfum', label: 'Parfum & body mist', re: /\b(parfum|perfume|body ?mist|edp|edt|eau de|cologne|minyak wangi)\b/i, f: ['showcase', 'detail', 'unboxing', 'ugc', 'asmr', 'grwm'] },
  { k: 'makeup', label: 'Makeup & kosmetik', re: /\b(makeup|make-up|lipstik|lipstick|lip ?(tint|cream|matte|gloss)|bedak|cushion|foundation|maskara|mascara|eyeliner|eyeshadow|blush ?on|blush|concealer|primer|kosmetik|setting spray|alis|brow)\b/i, f: ['demo', 'tangan', 'ugc', 'review', 'detail', 'asmr', 'showcase', 'grwm'] },
  { k: 'skincare', label: 'Skincare', re: /\b(skincare|serum|toner|essence|moisturi[sz]er|pelembab|sunscreen|sunblock|spf|facial wash|sabun muka|cleanser|masker wajah|sheet mask|krim wajah|night cream|day cream|micellar|exfoliat\w*|ampoule)\b/i, f: ['demo', 'ugc', 'tangan', 'detail', 'review', 'unboxing', 'showcase', 'grwm'] },
  { k: 'haircare', label: 'Hair care & perawatan tubuh', re: /\b(sampo|shampoo|kondisioner|conditioner|hair ?(mask|serum|tonic|oil|vitamin)|minyak rambut|body ?(lotion|wash|scrub|butter|serum)|lotion|sabun mandi|deodoran|deodorant|catok|hair ?dryer|pengering rambut|sisir)\b/i, f: ['demo', 'tangan', 'ugc', 'detail', 'review', 'masalah', 'grwm'] },
  { k: 'bayi', label: 'Perlengkapan bayi', re: /\b(bayi|baby|newborn|popok|diaper|dot|botol susu|empeng|stroller|gendongan|baby ?walker|bouncer|perlak|bedong|mpasi)\b/i, f: ['demo', 'tangan', 'masalah', 'unboxing', 'detail', 'ugc', 'balaskomen'] },
  { k: 'mainan', label: 'Mainan anak', re: /\b(mainan|toys?|lego|boneka|puzzle|slime|squishy|rc car|mobil remote|playdough|lilin mainan)\b/i, f: ['unboxing', 'demo', 'detail', 'ugc', 'asmr', 'haul', 'spill'] },
  { k: 'fashion', label: 'Baju, kaos, kemeja, dress', re: /\b(baju|kaos|kaus|t-?shirt|kemeja|blouse|blus|atasan|bawahan|dress|gaun|gamis|tunik|rok|skirt|celana|jeans|kulot|legging|jaket|jacket|hoodie|sweater|cardigan|kardigan|outer|blazer|rompi|setelan|piyama|pajamas?|daster|lingerie|kebaya|koko|batik|fashion|pakaian|outfit)\b/i, f: ['tryon', 'flatlay', 'ugc', 'detail', 'haul', 'pov', 'mirror', 'grwm'], skip: /\b(rak|lemari|gantungan|hanger|setrika|pembersih|deterjen|detergent|pelembut|laundry)\b/i },
  { k: 'kopi', label: 'Minuman & kopi', re: /\b(kopi|coffee|teh|tea|matcha|minuman|drink|sirup|syrup|jus|juice|susu bubuk|cokelat bubuk|creamer|boba)\b/i, f: ['demo', 'tangan', 'asmr', 'showcase', 'ugc', 'detail'], skip: /\b(mesin kopi|coffee maker|teko|tumbler|gelas|cangkir|botol minum)\b/i },
  { k: 'makanan', label: 'Makanan & camilan', re: /\b(makanan|camilan|cemilan|snack|keripik|kripik|kue|cookies|biskuit|cokelat|coklat|permen|frozen food|sambal|bumbu|mie|mi instan|seblak|basreng|makaroni|abon|rendang|food)\b/i, f: ['asmr', 'unboxing', 'detail', 'ugc', 'demo', 'haul'] },
  { k: 'dapur', label: 'Alat dapur', re: /\b(dapur|kitchen|panci|wajan|teflon|pisau|talenan|spatula|sutil|blender|chopper|mixer|rice cooker|magic com|air fryer|oven|kompor|toples|wadah makanan|food container|parutan|saringan|mesin kopi|coffee maker|teko|gelas|cangkir|piring|mangkok)\b/i, f: ['demo', 'masalah', 'tangan', 'detail', 'beforeafter', 'review', 'balaskomen'] },
  { k: 'kebersihan', label: 'Peralatan kebersihan', re: /\b(pel|mop|sapu|sikat|pembersih|cleaner|lap|kanebo|vacuum|penyedot debu|kemoceng|sabun cuci|deterjen|detergent|pewangi|disinfektan|tempat sampah|spray pembersih|penghilang noda)\b/i, f: ['masalah', 'demo', 'tangan', 'beforeafter', 'review', 'asmr', 'balaskomen'] },
  { k: 'perkakas', label: 'Peralatan listrik & perkakas', re: /\b(bor|obeng|tang|kunci pas|perkakas|toolkit|tool ?set|gergaji|gerinda|solder|lem tembak|meteran|stop ?kontak|terminal listrik|colokan|lampu|bohlam|led strip|kabel listrik|saklar)\b/i, f: ['demo', 'masalah', 'tangan', 'detail', 'review', 'beforeafter'], skip: /\b(lampu (hias|tidur|tumblr)|bola lampu hias)\b/i },
  { k: 'otomotif', label: 'Otomotif & aksesori kendaraan', re: /\b(mobil|motor|helm|jok|sarung jok|spion|ban|velg|oli|wiper|dashcam|car|otomotif|kendaraan|holder motor|cover motor|cover mobil|semir ban|parfum mobil)\b/i, f: ['demo', 'detail', 'masalah', 'versus', 'review', 'balaskomen'] },
  { k: 'peliharaan', label: 'Produk hewan peliharaan', re: /\b(kucing|anjing|hewan peliharaan|pet|cat food|dog food|kandang|pasir kucing|litter|makanan kucing|whiskas|aquarium|akuarium|ikan hias|burung)\b/i, f: ['demo', 'tangan', 'ugc', 'unboxing', 'masalah', 'detail'] },
  { k: 'olahraga', label: 'Perlengkapan olahraga', re: /\b(olahraga|gym|fitness|yoga|dumbbell|barbel|matras|resistance band|skipping|lompat tali|raket|bola|sepeda|jersey|treadmill|gripper|sport)\b/i, f: ['demo', 'pov', 'masalah', 'review', 'ugc', 'detail'] },
  { k: 'outdoor', label: 'Outdoor & traveling', re: /\b(camping|kemah|tenda|hiking|outdoor|traveling|travel|koper|luggage|carrier|sleeping bag|senter|flashlight|botol minum|tumbler|termos)\b/i, f: ['pov', 'demo', 'unboxing', 'detail', 'ugc', 'haul'] },
  { k: 'atk', label: 'Alat tulis & perlengkapan sekolah', re: /\b(alat tulis|pulpen|pena|pensil|penghapus|stabilo|highlighter|spidol|buku tulis|notebook|sticky notes?|binder|kotak pensil|tempat pensil|penggaris|stationery|tas sekolah)\b/i, f: ['unboxing', 'detail', 'haul', 'asmr', 'demo', 'showcase', 'spill'] },
  { k: 'buku', label: 'Buku & alat belajar', re: /\b(buku|novel|komik|book|flash ?card|alat peraga|edukasi|educational|kamus|al-?qur'?an|iqro)\b/i, f: ['detail', 'ugc', 'review', 'listicle', 'showcase', 'unboxing'] },
  { k: 'kesehatan', label: 'Produk kesehatan non-obat', re: /\b(termometer|thermometer|tensimeter|oximeter|timbangan badan|masker medis|kursi roda|alat pijat|massager|koyo|bantal leher|kompres|nebulizer|kesehatan)\b/i, f: ['detail', 'demo', 'unboxing', 'ugc', 'review', 'masalah'] },
  { k: 'furnitur', label: 'Furnitur', re: /\b(furnitur|furniture|meja|kursi|sofa|lemari|kasur|ranjang|dipan|rak|nakas|bufet|kabinet|cabinet|shelf|shelves)\b/i, f: ['showcase', 'detail', 'beforeafter', 'masalah', 'demo', 'balaskomen'] },
  { k: 'dekorasi', label: 'Dekorasi rumah', re: /\b(dekorasi|hiasan|decor|lukisan|poster|wallpaper|stiker dinding|vas|bunga palsu|tanaman hias palsu|lampu tidur|lampu hias|tirai|gorden|karpet|permadani|cermin hias|jam dinding|bantal sofa|sarung bantal|sprei|bed ?cover)\b/i, f: ['showcase', 'detail', 'beforeafter', 'pov', 'ugc', 'spill'] },
  { k: 'rumah', label: 'Peralatan rumah tangga', re: /\b(rumah tangga|household|gantungan|hanger|jemuran|setrika|kipas|exhaust|dispenser|organizer|kotak penyimpanan|storage|keranjang|rak|ember|gayung|keset|anti nyamuk|raket nyamuk)\b/i, f: ['masalah', 'demo', 'tangan', 'ugc', 'beforeafter', 'review', 'balaskomen'] },
  { k: 'digital', label: 'Produk digital (dengan objek fisik)', re: /\b(voucher|e-?book|kursus|course|template|aplikasi|langganan|subscription|software|lisensi|license|top ?up)\b/i, f: ['demo', 'review', 'listicle', 'podcast', 'seminar'] }
];

/** The category of a product from the table above, or null. */
export function categoryOf(f, c) {
  const t = [f && f.name, f && f.category, c && c.category, c && c.type, c && c.kind].filter(Boolean).join(' ');
  return CATEGORY_FORMATS.find((x) => x.re.test(t) && !(x.skip && x.skip.test(t))) || null;
}

/** "Otomatis": the content types for this product from its category, priority order, only those it can carry.
 * → { cat, label, angles } (angles empty: no category matched, the old rotation stays). */
export function autoAngles(f, c) {
  const cat = categoryOf(f, c);
  if (!cat) return { cat: '', label: '', angles: [] };
  const fits = (a) => ANGLE_INFO[a] && (!ANGLE_INFO[a].ok || ANGLE_INFO[a].ok(f, c));
  const angles = cat.f.filter(fits);
  // fewer than two fit (the facts lack what the others need): the rotation types it can carry keep the videos varied
  if (angles.length < 2) for (const a of ROTATE) if (fits(a) && !angles.includes(a)) angles.push(a);
  return { cat: cat.k, label: cat.label, angles };
}
