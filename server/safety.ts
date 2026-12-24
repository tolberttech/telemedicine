/**
 * A simple safety net, not a drug-interaction checker: it compares medicine names with recorded allergies,
 * including common relatives (someone allergic to penicillin should not get amoxicillin).
 * Clinicians always see the full allergy list as well.
 */
const FAMILIES: string[][] = [
  ['penicillin', 'amoxicillin', 'amoxycillin', 'ampicillin', 'augmentin', 'co-amoxiclav', 'cloxacillin', 'flucloxacillin', 'benzylpenicillin', 'benzathine', 'ampiclox', 'piperacillin'],
  ['cephalosporin', 'ceftriaxone', 'cefixime', 'cefuroxime', 'cephalexin', 'cefalexin', 'cefotaxime', 'cefpodoxime'],
  ['sulfa', 'sulpha', 'sulfonamide', 'cotrimoxazole', 'co-trimoxazole', 'septrin', 'bactrim', 'sulfamethoxazole', 'sulfadoxine', 'fansidar'],
  ['nsaid', 'aspirin', 'ibuprofen', 'diclofenac', 'naproxen', 'indomethacin', 'ketorolac', 'piroxicam', 'brufen'],
  ['quinolone', 'ciprofloxacin', 'levofloxacin', 'ofloxacin', 'norfloxacin', 'moxifloxacin'],
  ['macrolide', 'erythromycin', 'azithromycin', 'clarithromycin'],
  ['tetracycline', 'doxycycline', 'minocycline'],
  ['artemisinin', 'artemether', 'artesunate', 'coartem', 'lumefantrine', 'amodiaquine'],
  ['quinine', 'chloroquine', 'hydroxychloroquine', 'mefloquine'],
  ['paracetamol', 'acetaminophen', 'panadol', 'tylenol'],
];

export function allergyMatches(drugs: string[], allergies: string[]) {
  const out: { drug: string; allergy: string }[] = [];
  for (const drug of drugs) {
    const d = drug.toLowerCase();
    const names = d.split(/[^a-z-]+/).filter((w) => w.length >= 4);
    for (const allergy of allergies) {
      const a = allergy.toLowerCase();
      const related = FAMILIES.some((f) => f.some((n) => d.includes(n)) && f.some((n) => a.includes(n)));
      if (related || names.some((n) => a.includes(n))) out.push({ drug, allergy });
    }
  }
  return out;
}
