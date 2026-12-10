/** What a player entered a tournament as. `club` is only an entry name: a
 *  player's สโมสร is the one on their BAT profile. */
export type AffiliationKind = 'country' | 'province' | 'school' | 'university' | 'club'

export const THAI_PROVINCES = [
  'กรุงเทพมหานคร', 'กระบี่', 'กาญจนบุรี', 'กาฬสินธุ์', 'กำแพงเพชร', 'ขอนแก่น', 'จันทบุรี', 'ฉะเชิงเทรา',
  'ชลบุรี', 'ชัยนาท', 'ชัยภูมิ', 'ชุมพร', 'เชียงราย', 'เชียงใหม่', 'ตรัง', 'ตราด', 'ตาก', 'นครนายก',
  'นครปฐม', 'นครพนม', 'นครราชสีมา', 'นครศรีธรรมราช', 'นครสวรรค์', 'นนทบุรี', 'นราธิวาส', 'น่าน',
  'บึงกาฬ', 'บุรีรัมย์', 'ปทุมธานี', 'ประจวบคีรีขันธ์', 'ปราจีนบุรี', 'ปัตตานี', 'พระนครศรีอยุธยา',
  'พะเยา', 'พังงา', 'พัทลุง', 'พิจิตร', 'พิษณุโลก', 'เพชรบุรี', 'เพชรบูรณ์', 'แพร่', 'ภูเก็ต',
  'มหาสารคาม', 'มุกดาหาร', 'แม่ฮ่องสอน', 'ยโสธร', 'ยะลา', 'ร้อยเอ็ด', 'ระนอง', 'ระยอง', 'ราชบุรี',
  'ลพบุรี', 'ลำปาง', 'ลำพูน', 'เลย', 'ศรีสะเกษ', 'สกลนคร', 'สงขลา', 'สตูล', 'สมุทรปราการ',
  'สมุทรสงคราม', 'สมุทรสาคร', 'สระแก้ว', 'สระบุรี', 'สิงห์บุรี', 'สุโขทัย', 'สุพรรณบุรี',
  'สุราษฎร์ธานี', 'สุรินทร์', 'หนองคาย', 'หนองบัวลำภู', 'อ่างทอง', 'อำนาจเจริญ', 'อุดรธานี',
  'อุตรดิตถ์', 'อุทัยธานี', 'อุบลราชธานี',
] as const

const PROVINCE_NAMES = new Set<string>([...THAI_PROVINCES, 'กรุงเทพ', 'กทม', 'กทม.', 'อยุธยา'])
const COUNTRY_NAMES = new Set(['thailand', 'tha', 'ไทย', 'ประเทศไทย', 'ทีมชาติไทย', 'thailand national team'])

export function classifyAffiliation(raw: string): AffiliationKind {
  const name = raw.trim().replace(/\s+/g, ' ')
  if (COUNTRY_NAMES.has(name.toLowerCase())) return 'country'
  const bare = name.replace(/^(จังหวัด|จ\.)\s*/, '')
  if (PROVINCE_NAMES.has(bare)) return 'province'
  if (/^(รร\.|โรงเรียน)/.test(name) || /school/i.test(name)) return 'school'
  if (/^(ม\.|มหาวิทยาลัย|มรภ\.|มทร\.)/.test(name) || /university/i.test(name)) return 'university'
  return 'club'
}
