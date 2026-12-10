import { classifyAffiliation, THAI_PROVINCES } from '@/lib/current-club/affiliation-kind'

test('there are 77 provinces', () => {
  expect(THAI_PROVINCES).toHaveLength(77)
  expect(new Set(THAI_PROVINCES).size).toBe(77)
})

test.each([
  ['Thailand', 'country'],
  ['THA', 'country'],
  ['ทีมชาติไทย', 'country'],
  ['อุทัยธานี', 'province'],
  ['จังหวัดลำปาง', 'province'],
  ['จ.ชลบุรี', 'province'],
  ['จ. ชลบุรี', 'province'],
  ['กรุงเทพมหานคร', 'province'],
  ['กทม.', 'province'],
  ['รร.พิทักษ์ศิษย์วิทยา', 'school'],
  ['โรงเรียนสาธิต', 'school'],
  ['Bangkok Patana School', 'school'],
  ['มรภ.พระนคร', 'university'],
  ['ม.ธรรมศาสตร์', 'university'],
  ['มหาวิทยาลัยเกษตรศาสตร์', 'university'],
  ['มทร.ธัญบุรี', 'university'],
  ['ซาตี๋', 'club'],
  ['แบดมินตันซาตี๋', 'club'],
  ['TANANON BADMINTON CLUB', 'club'],
  ['ชลบุรีแบดมินตันคลับ', 'club'],
  ['สาธิตประสานมิตร มัธยม', 'school'],
  ['สาธิตจุฬาลงกรณ์มหาวิทยาลัย', 'school'],
  ['สาธิตเกษตร', 'school'],
  ['ร.ร อนุบาลกำแพงเพชร', 'school'],
  ['อนุบาลกำแพงเพชร', 'school'],
  ['พิบูลวิทยาลัย', 'school'],
  ['สามัคคีวิทยาคม', 'school'],
  ['ปิติศึกษา', 'school'],
  ['กรุงเทพคริสเตียนวิทยาลัย', 'school'],
  ['จุฬาลงกรณ์มหาวิทยาลัย', 'university'],
  ['Malaysia', 'country'],
  ['Singapore', 'country'],
  ['Hong Kong', 'country'],
  ['Team Malaysia', 'country'],
  ['TEAM INDIA', 'country'],
  ['Team Lao', 'country'],
  ['กองทัพอากาศ', 'club'],
  ['ศูนย์การเรียนสยามวิชชาลัย', 'school'],
  ['ศูนย์การเรียนเซนต์ยอห์นบอสโก อุปถัมภ์', 'school'],
])('%s is %s', (name, kind) => {
  expect(classifyAffiliation(name)).toBe(kind)
})
