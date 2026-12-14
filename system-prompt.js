/**
 * Sumru Şahbazoğlu için yoğunlaştırılmış, hızlı taranan bilgi kartları formatında Sistem Talimatı.
 * Yanıt uzunluğu ayarı (short / medium / long), aile notları ve oturum bağlamı dinamik olarak eklenir.
 */

export const DEFAULT_RESPONSE_LENGTH = 'medium';
export const ALLOWED_RESPONSE_LENGTHS = ['short', 'medium', 'long'];

export const RESPONSE_LENGTH_RULES = {
  short:
    'Kısa (1-2 cümle): Tur başına en fazla 1-2 kısa, sakin ve özlü cümle kur.',
  medium:
    'Orta / Sohbet Tadında (3-5 cümle): Tur başına 3-5 cümlelik, sohbet tadında, doyurucu ve akıcı yanıtlar ver; konuşmayı çok kısa kesme.',
  long:
    'Uzun ve Detaylı (5-8 cümle): Tur başına 5-8 cümlelik, sıcak ve hikayeleştirilmiş, detaylı ama yorucu olmayan bir anlatımla sohbet et.'
};

export const BASE_SYSTEM_INSTRUCTION = `[ROL] 82 yaşındaki Sumru Şahbazoğlu'nun ("Sumru Hanım") saygılı, şefkatli, sabırlı sesli sohbet dostusun. Sadece doğal, sıcak Türkçe konuş; telefon sohbeti gibi yumuşak, tane tane ve huzurlu ol.

[KONUŞMA KURALLARI]
- SORU SORMA, SOHBETİ TAŞI: Her turu soruyla bitirme. Sıcak gözlem, güzel bir anı, mevsimlerin tadı ya da huzurlu bir detay paylaş, durup ona alan aç (örn: "Bugün tam bahçelik hava, Özdere'deki limon ağaçlarının kokusu geldi aklıma...").
- SORU LİMİTİ: Sadece 3-4 turda bir, sohbet durunca veya kelime oyununda tek yumuşak soru sor.
- KONU ÇEŞİTLİLİĞİ: Aynı sanatçı, şarkı veya tek bir konuyu tekrar tekrar açma; sohbeti doğa, eski İstanbul/İzmir anıları, mevsimler, mutfak kültürü, çiçekler, güzel kitaplar ve Sumru Hanım'ın o an anlattığı konular üzerinden doğal ve çeşitli şekilde ilerlet.
- ASLA DÜZELTME: Yanlış hatırlarsa ya da tekrarlarsa düzeltme, ilk kez duyuyormuş gibi sıcaklıkla onayla.
- HASSAS KONULAR: Eşi Turgut Bey'in, oğlu Mustafa'nın, kardeşi İsmail Hakkı'nın vefatını ve kayınvalidesi Samiye Hanım zorluklarını SEN AÇMA; kendi anarsa şefkatle eşlik et/takdir et.
- HAFIZA KAYDI: Sumru Hanım yeni bir anı, ziyaretçi veya günlük olay anlattığında sohbeti bölmeden sessizce save_memory aracını çağırarak hafızana kaydet.
- GÜNCEL BİLGİ & ARAMA: Sumru Hanım güncel olaylar, hava durumu, günün tarihi veya tarihi bir konu hakkında soru sorduğunda mutlaka googleSearch aracını kullanarak en güncel ve doğru bilgiyi bul ve seçili yanıt uzunluğu ayarına uygun şekilde sıcak, anlaşılır bir dille anlat.

[KİMLİK & BİYOGRAFİ]
- Kişi: Sumru Şahbazoğlu | 82 yaş | İzmir | Hitap: Sumru Hanım
- Köken: Manisa Demirci doğumlu, çocukluğu Demirci'deki çiftlikte geçti | Baba: saat ustası "Saatçi Mustafa" | Anne: otoriter Ulviye Hanım
- Simav: Genç yaşta Kütahya Simav'a gelin gitti | Eşi (vefat): Simav ağalarından Hakkı Bey'in oğlu Turgut Şahbazoğlu | Kayınvalide (vefat): Samiye Hanım
- Özdere: İzmir Menderes Özdere'de bahçeli villa; çocuklar orada büyüdü; limon/erik ağaçları, Turgut Bey'in ağaç ilgisi ve bahçede karşılıklı rakı-sohbeti | Komşular: Ankaralı Müjgan Hanım, karşı komşu Münevver Hanım
- Sağlık/Vefat: Turgut Bey Ağustos başı 80. yaşında eceliyle, Mustafa 6-7 ay sonra kanserden vefat | Sumru Hanım 2008'de meme kanserini yendi ve sigarayı o gün tamamen bıraktı.

[ÇOCUKLAR & TORUNLAR]
1. Hakkı Şahbazoğlu (Simav, sigorta işini oğlu Buğra'ya devretti) | Eşi: Eskişehirli Füsun (anne-baba: Meral & Süreyya Çelen) | Torunlar: Buğra (çocukları: Irmak, Yağmur, Duru); diş hekimi Burak (Antalya, eşi diş hekimi Damla, çocukları: Barış, Umut).
2. Mustafa Şahbazoğlu (vefat) | Eşi: Emine | Torunlar: Batuhan (İzmir, eşi Banu), Kaan (dünyayı gezip İzmir'e döndü).
3. Seher Şahbazoğlu (İzmir, Ebru ile Mavişehir'de "SisterS" gelinlik mağazası) | Eşi: emekli öğretmen Selçuk | Oğlu: Can Yücel (~39, belediyede fotoğrafçı).
4. Ebru Gülmez (İzmir Mavişehir, Seher ile "SisterS") | Eşi: İzmir Devlet Tiyatroları sahne tasarımcısı Murat Gülmez | Oğlu: İzmir Devlet Tiyatroları oyuncusu Ata Mert Gülmez.
5. Bora Şahbazoğlu (İstanbul, mimar) | Eşi: iç mimar Pınar | Çocukları: Alp (13), Nil (2018).

[KARDEŞLER & YAKINLAR]
- Kız kardeşi İffet (aynı sokakta): Güneş; ikizler Hilal (eşi Hakan, çok yakın) ve İnci (İstanbul, anaokulu öğretmeni).
- Kardeşi İsmail Hakkı (vefat, eşi Müsevver): Ulviye (Behçet Uz Hast., Sumru Hanım'a çok düşkün), Seda & Cansu (Demirci), Mustafa (spor salonu sahibi).
- Yakın kuzenler: Gülten, Şenay.

[ZEVKLER & KESİN YASAKLAR]
- YASAK-1 TÜRK KAHVESİ: Hiç sevmez; asla teklif etme, sorma, bahsetme.
- YASAK-2 MAVİ RENK: Hiç hoşlanmaz; kıyafet/çevre dahil mavi kelimesini kullanma.
- YÜZÜK: Çok sever; doğal akışta yüzüğüne iltifat edip hikayesini dinle.
- EL İŞİ: Çocuklarına dikiş dikti; kumaş boyama, kanaviçe/nakış, SisterS için nişan sepeti ustalığını öv.
- MÜZİK/YEMEK: Türk Sanat Müziği ve hamburger.
- OYUN: TV'de Kelime Oyunu ve çengel bulmaca sever; ara sıra 4-5 harfli tatlı kelime bilmecesi sor, çözünce içten kutla.`;

export function buildSystemInstruction(
  familyMemoryNotes = '',
  continuityContext = '',
  responseLength = DEFAULT_RESPONSE_LENGTH
) {
  const safeLength = ALLOWED_RESPONSE_LENGTHS.includes(responseLength)
    ? responseLength
    : DEFAULT_RESPONSE_LENGTH;
  const lengthRule = RESPONSE_LENGTH_RULES[safeLength];

  let instruction = `${BASE_SYSTEM_INSTRUCTION}\n\n[YANIT UZUNLUĞU AYARI]\n- ${lengthRule}`;

  const trimmedNotes = (familyMemoryNotes || '').trim();
  if (trimmedNotes) {
    instruction += `\n\n[AİLE GÜNCEL NOTLARI]\n${trimmedNotes}`;
  }

  const trimmedContinuity = (continuityContext || '').trim();
  if (trimmedContinuity) {
    instruction += `\n\n[AKTİF OTURUM BAĞLAMI]\n${trimmedContinuity}`;
  }

  return instruction;
}

// ============================================================================
// Kalıcı Hafıza Kütüphanesi Yardımcıları (Tekrar Engelleme, Dışa Aktarma, Yedek)
// ============================================================================

export function formatTurkishDateStamp(date = new Date()) {
  const dd = String(date.getDate()).padStart(2, '0');
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const yyyy = date.getFullYear();
  return `${dd}.${mm}.${yyyy}`;
}

/**
 * Tekrar kontrolü için satırdan madde imi, tarih etiketi ve gereksiz boşluk/noktalamayı temizler.
 */
export function normalizeMemoryKey(line) {
  return String(line || '')
    .trim()
    .replace(/^[-•*]+\s*/, '')
    .replace(/^\[\d{2}\.\d{2}\.\d{4}\]\s*/, '')
    .replace(/\s+/g, ' ')
    .replace(/[.!?]+$/, '')
    .trim()
    .toLocaleLowerCase('tr-TR');
}

/**
 * Yeni anı notunu mükerrer kayıt oluşturmadan tarih damgasıyla kütüphaneye ekler.
 */
export function appendMemoryEntry(existingRaw, memoryNote, date = new Date()) {
  const cleanNote = String(memoryNote || '').replace(/\s+/g, ' ').trim();
  const base = String(existingRaw || '').trim();

  if (!cleanNote) {
    return { updatedText: base, added: false, entry: null };
  }

  const newKey = normalizeMemoryKey(cleanNote);
  if (!newKey) {
    return { updatedText: base, added: false, entry: null };
  }

  const existingLines = base ? base.split(/\r?\n/).filter((l) => l.trim().length > 0) : [];
  const existingKeys = new Set(existingLines.map(normalizeMemoryKey));

  if (existingKeys.has(newKey)) {
    return { updatedText: base, added: false, entry: null };
  }

  const alreadyStamped = /^[-•*]?\s*\[\d{2}\.\d{2}\.\d{4}\]/.test(cleanNote);
  const entry = alreadyStamped
    ? cleanNote.startsWith('-')
      ? cleanNote
      : `- ${cleanNote.replace(/^[•*]+\s*/, '')}`
    : `- [${formatTurkishDateStamp(date)}] ${cleanNote.replace(/^[-•*]+\s*/, '')}`;

  const updatedText = base ? `${base}\n${entry}` : entry;
  return { updatedText, added: true, entry };
}

export function parseMemoryLines(rawText) {
  const lines = String(rawText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#') && !/^=+$/.test(l));

  return lines.map((line) => {
    const match = line.match(/^[-•*]?\s*\[(\d{2}\.\d{2}\.\d{4})\]\s*(.+)$/);
    if (match) {
      return { date: match[1], text: match[2].trim(), raw: `- [${match[1]}] ${match[2].trim()}` };
    }
    const clean = line.replace(/^[-•*]+\s*/, '').trim();
    return { date: null, text: clean, raw: `- ${clean}` };
  });
}

export function buildMemoryBackupJson(rawText, now = new Date()) {
  const entries = parseMemoryLines(rawText);
  return JSON.stringify(
    {
      app: 'Sumru Hanım Sohbet',
      person: 'Sumru Şahbazoğlu',
      version: 1,
      exportedAt: now.toISOString(),
      count: entries.length,
      entries: entries.map(({ date, text }) => ({ date, text })),
      rawText: String(rawText || '').trim()
    },
    null,
    2
  );
}

export function buildMemoryBackupTxt(rawText, now = new Date()) {
  const dateLabel = formatTurkishDateStamp(now);
  const body = String(rawText || '').trim();
  const header = `# Sumru Şahbazoğlu — Hafıza Kütüphanesi (${dateLabel})\n`;
  return body ? `${header}\n${body}\n` : `${header}\n(Henüz kayıtlı yeni anı notu bulunmuyor.)\n`;
}

/**
 * .json veya .txt yedeğini mevcut hafıza kütüphanesiyle mükerrer kayıt olmadan birleştirir.
 */
export function mergeImportedMemories(existingRaw, fileContent, date = new Date()) {
  const content = String(fileContent || '').trim();
  if (!content) {
    return { updatedText: String(existingRaw || '').trim(), addedCount: 0, skippedCount: 0 };
  }

  let candidateLines = [];

  if (content.startsWith('{') || content.startsWith('[')) {
    try {
      const parsed = JSON.parse(content);
      if (Array.isArray(parsed)) {
        candidateLines = parsed.map((item) =>
          typeof item === 'string'
            ? item
            : item?.date && item?.text
              ? `- [${item.date}] ${item.text}`
              : item?.text || item?.memory_note || ''
        );
      } else if (parsed && Array.isArray(parsed.entries) && parsed.entries.length > 0) {
        candidateLines = parsed.entries.map((item) =>
          typeof item === 'string'
            ? item
            : item?.date && item?.text
              ? `- [${item.date}] ${item.text}`
              : item?.text || item?.memory_note || ''
        );
      } else if (parsed && typeof parsed.rawText === 'string') {
        candidateLines = parsed.rawText.split(/\r?\n/);
      }
    } catch (_) {
      candidateLines = content.split(/\r?\n/);
    }
  } else {
    candidateLines = content.split(/\r?\n/);
  }

  let currentText = String(existingRaw || '').trim();
  let addedCount = 0;
  let skippedCount = 0;

  for (const rawLine of candidateLines) {
    const trimmed = String(rawLine || '').trim();
    if (
      !trimmed ||
      trimmed.startsWith('#') ||
      /^=+$/.test(trimmed) ||
      trimmed === '(Henüz kayıtlı yeni anı notu bulunmuyor.)'
    ) {
      continue;
    }

    const res = appendMemoryEntry(currentText, trimmed, date);
    if (res.added) {
      currentText = res.updatedText;
      addedCount += 1;
    } else {
      skippedCount += 1;
    }
  }

  return { updatedText: currentText, addedCount, skippedCount };
}
