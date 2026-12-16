/**
 * Phase 1a slice 3 (16 Dec): a fixed set of pages and questions with known right answers, for search tests that run
 * free on every test run. The pages are written for this test (no textbook text): short, the way a textbook page
 * reads, with near-miss pages that share words with the right one. Page numbers are PDF page numbers of a book whose
 * first page is PDF page 1.
 */
export const FIXTURE_PAGES: string[][] = [
  // 1
  ["Chapter 18 The Heart", "Cardiac Muscle", "Cardiac muscle cells are short, branched and joined end to end by intercalated discs.", "The discs hold gap junctions, so an electrical signal spreads from cell to cell and the muscle contracts as one unit.", "Cardiac muscle cannot be tetanised, because its refractory period lasts almost as long as the contraction."],
  // 2
  ["The Conduction System", "The sinoatrial node in the wall of the right atrium is the natural pacemaker.", "Its pacemaker cells have no stable resting potential: sodium leaks in slowly until threshold is reached.", "This autorhythmicity sets the heart rate of about 70 to 80 beats a minute.", "The signal then passes to the atrioventricular node, the bundle of His and the Purkinje fibres."],
  // 3
  ["The Cardiac Action Potential", "In ventricular muscle the action potential has a long plateau phase.", "During the plateau, slow calcium channels stay open while potassium leaves, so the membrane stays depolarised.", "The plateau gives a long refractory period and lets the ventricles fill before the next beat."],
  // 4
  ["The Cardiac Cycle", "Isovolumic contraction: all four valves are closed and ventricular pressure rises with no change in volume.", "Ejection begins when ventricular pressure exceeds aortic pressure and the semilunar valves open.", "The dicrotic notch on the aortic pressure curve marks closure of the aortic valve."],
  // 5
  ["Heart Sounds", "The first heart sound, S1, is the closure of the mitral and tricuspid valves at the start of systole.", "The second heart sound, S2, is the closure of the aortic and pulmonary valves.", "Listening with a stethoscope, the two sounds are heard as lub and dub; a murmur suggests turbulent flow through a valve."],
  // 6
  ["Cardiac Output", "Stroke volume is the volume of blood ejected by one ventricle in one beat, about 70 mL at rest.", "It equals end diastolic volume minus end systolic volume.", "Cardiac output is stroke volume multiplied by heart rate, about 5 litres a minute."],
  // 7
  ["The Frank-Starling Mechanism", "The more the ventricle is filled in diastole, the more strongly it contracts.", "Greater venous return stretches the muscle fibres, and the stroke volume rises to match.", "This is the Frank-Starling law of the heart."],
  // 8
  ["Chapter 19 Blood", "Red Blood Cells", "Erythrocytes carry oxygen bound to haemoglobin.", "Their production, erythropoiesis, is driven by erythropoietin, a hormone made by the kidney when oxygen in the blood is low."],
  // 9
  ["Blood Groups: the ABO System", "Red cells carry antigens on their surface. Group A cells carry antigen A, group B cells antigen B, group AB both and group O neither.", "Plasma carries antibodies against the antigens the cells lack.", "A transfusion of the wrong group causes agglutination of the donor cells by the antibodies.", "Blood groups are checked before every transfusion."],
  // 10
  ["The Rh Factor", "The Rh factor is another red cell antigen, named after the rhesus monkey.", "People whose cells carry it are Rh positive; those without it are Rh negative.", "An Rh negative mother carrying an Rh positive baby can make anti-Rh antibodies, which may harm a later Rh positive baby."],
  // 11
  ["Haemostasis", "When a vessel is cut, bleeding is stopped in three steps.", "First the vessel narrows, a vascular spasm. Then platelets stick to the torn wall and form a platelet plug.", "Finally coagulation turns fibrinogen into fibrin threads that hold the clot together."],
  // 12
  ["Chapter 20 Blood Vessels", "Capillary Exchange", "Water and small solutes cross the capillary wall.", "Blood pressure pushes fluid out at the arterial end; osmotic pressure from plasma proteins draws it back at the venous end."],
  // 13
  ["Regulation of Blood Pressure", "The baroreceptor reflex: stretch receptors in the carotid sinus and aortic arch sense a fall in blood pressure on standing up.", "They signal the medulla, which raises heart rate and narrows the arterioles within seconds.", "Over hours, the renin-angiotensin mechanism and aldosterone help the kidney keep salt and water."],
  // 14 Near miss for the heart pages: a page about exercise that mentions many heart words in passing.
  ["Exercise and the Body", "During exercise the heart beats faster and the blood flow to muscles rises.", "Breathing deepens and the body sweats to lose heat.", "Regular exercise lowers the resting heart rate over months."],
];

/** Pages with these PDF numbers are review pages in the fixture book: they are kept apart and never searched. */
export const FIXTURE_REVIEW: string[][] = [
  ["Review Questions", "1. What is the Rh factor? 2. What sets the heart rate? 3. What is stroke volume?", "4. Describe the heart sounds."],
];

export interface FixtureQuestion {
  kind: "textbook words" | "everyday words";
  q: string;
  right: number[];
}

export const FIXTURE_QUESTIONS: FixtureQuestion[] = [
  { kind: "textbook words", q: "What is the dicrotic notch?", right: [4] },
  { kind: "textbook words", q: "Explain isovolumic contraction", right: [4] },
  { kind: "textbook words", q: "Explain the Frank-Starling mechanism", right: [7] },
  { kind: "textbook words", q: "Plateau phase of the cardiac action potential", right: [3] },
  { kind: "textbook words", q: "Role of erythropoietin", right: [8] },
  { kind: "textbook words", q: "What is the Rh factor?", right: [10] },
  { kind: "textbook words", q: "Renin-angiotensin mechanism", right: [13] },
  { kind: "textbook words", q: "intercalated discs", right: [1] },
  { kind: "textbook words", q: "ABO blood groups", right: [9] },
  { kind: "everyday words", q: "Why does the heart make a lub dub sound?", right: [5] },
  { kind: "everyday words", q: "What makes the heartbeat start on its own?", right: [2] },
  { kind: "everyday words", q: "How much blood does the heart push out in one beat?", right: [6] },
  { kind: "everyday words", q: "How does a cut stop bleeding?", right: [11] },
];
