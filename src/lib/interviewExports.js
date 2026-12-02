import * as XLSX from 'xlsx'
import { Resvg } from '@resvg/resvg-js'

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

const clip = (s, max = 26) => {
  const str = String(s ?? '').trim() || '—'
  return str.length > max ? `${str.slice(0, max - 1)}…` : str
}

/** Generates a real .xlsx workbook buffer for all interviews scheduled on `date`. */
export function generateDailyInterviewsExcel(date, rows) {
  const sheetRows = rows.map((r, idx) => ({
    'S.No': idx + 1,
    Date: date,
    'Time Slot': r.interview_time || '',
    'Candidate Name': r.candidate_name || '',
    'Candidate Mobile': r.phone || '',
    'Company Name': r.company_name || '',
    Domain: r.domain || '',
    Round: r.round || '',
    'HR Name': r.hr_name || '',
    'HR Mobile': r.hr_phone || '',
    'HR Email': r.hr_email || '',
  }))

  const wb = XLSX.utils.book_new()
  const ws = XLSX.utils.json_to_sheet(sheetRows)
  ws['!cols'] = [
    { wch: 6 }, { wch: 12 }, { wch: 20 }, { wch: 22 }, { wch: 14 },
    { wch: 20 }, { wch: 16 }, { wch: 20 }, { wch: 18 }, { wch: 14 }, { wch: 24 },
  ]
  XLSX.utils.book_append_sheet(wb, ws, 'Interviews')
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })
  return {
    filename: `interviews-${date}.xlsx`,
    content: Buffer.from(buf).toString('base64'),
  }
}

/** Generates a WhatsApp-ready PNG summary image of all interviews scheduled on `date`. */
export function generateDailyInterviewsPng(date, rows) {
  const width = 1080
  const rowH = 56
  const headerH = 150
  const tableHeaderH = 44
  const footerH = 64
  const padding = 32
  const height = headerH + tableHeaderH + Math.max(1, rows.length) * rowH + footerH + padding * 2

  const rowsSvg = rows
    .map((r, i) => {
      const y = padding + headerH + tableHeaderH + i * rowH
      const bg = i % 2 === 0 ? '#FFFFFF' : '#F8FAFC'
      const rowDate = r.interview_date?.toISOString?.().slice(0, 10) ?? String(r.interview_date || date).slice(0, 10)
      return `
        <rect x="${padding}" y="${y}" width="${width - padding * 2}" height="${rowH}" fill="${bg}" />
        <line x1="${padding}" y1="${y + rowH}" x2="${width - padding}" y2="${y + rowH}" stroke="#E7EAF0" stroke-width="1" />
        <text x="${padding + 18}" y="${y + 33}" font-family="sans-serif" font-size="14" font-weight="700" fill="#00A956">${i + 1}</text>
        <text x="${padding + 58}" y="${y + 33}" font-family="sans-serif" font-size="13" fill="#475569">${esc(rowDate)}</text>
        <text x="${padding + 168}" y="${y + 33}" font-family="sans-serif" font-size="13" font-weight="600" fill="#172033">${esc(clip(r.interview_time, 19))}</text>
        <text x="${padding + 350}" y="${y + 33}" font-family="sans-serif" font-size="14" font-weight="700" fill="#172033">${esc(clip(r.candidate_name, 20))}</text>
        <text x="${padding + 555}" y="${y + 33}" font-family="sans-serif" font-size="13" font-weight="600" fill="#172033">${esc(clip(r.company_name, 18))}</text>
        <text x="${padding + 740}" y="${y + 33}" font-family="sans-serif" font-size="13" fill="#475569">${esc(clip(r.domain, 15))}</text>
        <text x="${padding + 890}" y="${y + 33}" font-family="sans-serif" font-size="13" fill="#475569">${esc(clip(r.round, 16))}</text>
      `
    })
    .join('')

  const footerY = padding + headerH + tableHeaderH + Math.max(1, rows.length) * rowH

  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
      <rect width="${width}" height="${height}" fill="#F6F8FC" />
      <rect x="${padding}" y="${padding}" width="${width - padding * 2}" height="${height - padding * 2}" rx="18" fill="#FFFFFF" stroke="#E7EAF0" stroke-width="1.5" />
      <rect x="${padding}" y="${padding}" width="${width - padding * 2}" height="8" rx="4" fill="#00BF63" />

      <!-- Header -->
      <text x="${padding + 28}" y="${padding + 54}" font-family="sans-serif" font-size="24" font-weight="800" fill="#172033">DIGITON TECHNOLOGIES</text>
      <text x="${padding + 28}" y="${padding + 82}" font-family="sans-serif" font-size="15" font-weight="500" fill="#667085">Daily Placement Interview Schedule · ${esc(date)}</text>

      <!-- Count Pill -->
      <rect x="${width - padding - 238}" y="${padding + 32}" width="210" height="58" rx="14" fill="#E8F8F0" stroke="#00BF63" stroke-width="1" />
      <text x="${width - padding - 133}" y="${padding + 55}" text-anchor="middle" font-family="sans-serif" font-size="11" font-weight="700" fill="#00A956">TOTAL SCHEDULED</text>
      <text x="${width - padding - 133}" y="${padding + 79}" text-anchor="middle" font-family="sans-serif" font-size="20" font-weight="800" fill="#172033">${rows.length} Interview${rows.length === 1 ? '' : 's'}</text>

      <!-- Table Header -->
      <rect x="${padding}" y="${padding + headerH}" width="${width - padding * 2}" height="${tableHeaderH}" fill="#F1F5F9" />
      <text x="${padding + 18}" y="${padding + headerH + 27}" font-family="sans-serif" font-size="12" font-weight="700" fill="#475569">#</text>
      <text x="${padding + 58}" y="${padding + headerH + 27}" font-family="sans-serif" font-size="12" font-weight="700" fill="#475569">DATE</text>
      <text x="${padding + 168}" y="${padding + headerH + 27}" font-family="sans-serif" font-size="12" font-weight="700" fill="#475569">TIME SLOT</text>
      <text x="${padding + 350}" y="${padding + headerH + 27}" font-family="sans-serif" font-size="12" font-weight="700" fill="#475569">CANDIDATE NAME</text>
      <text x="${padding + 555}" y="${padding + headerH + 27}" font-family="sans-serif" font-size="12" font-weight="700" fill="#475569">COMPANY NAME</text>
      <text x="${padding + 740}" y="${padding + headerH + 27}" font-family="sans-serif" font-size="12" font-weight="700" fill="#475569">DOMAIN</text>
      <text x="${padding + 890}" y="${padding + headerH + 27}" font-family="sans-serif" font-size="12" font-weight="700" fill="#475569">ROUND</text>

      ${rowsSvg}

      <!-- Footer -->
      <rect x="${padding}" y="${footerY}" width="${width - padding * 2}" height="${footerH}" fill="#F8FAFC" />
      <text x="${padding + 28}" y="${footerY + 38}" font-family="sans-serif" font-size="13" font-weight="600" fill="#667085">Digiton Technologies · 044 42035371 · admin@digitontechnologies.com · digitontechnologies.com</text>
    </svg>
  `

  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: width },
    font: { loadSystemFonts: true },
  })
  const pngData = resvg.render()
  return {
    filename: `interviews-${date}.png`,
    content: Buffer.from(pngData.asPng()).toString('base64'),
  }
}
