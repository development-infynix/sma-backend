/** The starting checklists and settings of a new installation. No people or salons. */
export const defaultLists = [
  {
    id: 'uniform',
    kind: 'day',
    name: 'Staff uniform and grooming',
    sort: 1,
    items: [
      'All staff in prescribed uniform',
      'Name badges worn by every staff member',
      'Hair groomed or tied as per standard',
      'Footwear follows salon policy',
      'Nails clean; minimal jewellery; no strong perfume',
    ],
  },
  {
    id: 'huddle',
    kind: 'day',
    name: 'Daily huddle meeting',
    sort: 2,
    items: [
      'Huddle held before opening',
      "Yesterday's sales vs target reviewed",
      "Today's appointments and stylist allocation discussed",
      'Current offers and contests explained',
      'Staff attendance recorded',
    ],
  },
  {
    id: 'hygiene',
    kind: 'day',
    name: 'Salon hygiene',
    sort: 3,
    items: [
      'Floor, stations and mirrors cleaned',
      'Combs, scissors and clippers sterilised',
      'Fresh towels and disposable capes stocked',
      'Wash basins and spa area sanitised',
      'Washrooms cleaned and stocked',
      'Waste bins emptied and relined',
    ],
  },
  {
    id: 'opening',
    kind: 'day',
    name: 'Manager opening checks',
    sort: 4,
    items: [
      'AC, lighting and music working',
      'Retail shelf and back-bar stock checked',
      'Billing system and card/UPI machine working',
      'Cash float counted and verified',
      'Appointment book reviewed',
      'Reception and waiting area ready',
    ],
  },
  {
    id: 'closing',
    kind: 'closing',
    name: 'Closing checklist',
    sort: 5,
    items: [
      'Cash counted and matched with billing',
      'Day-end sales report shared with cluster manager',
      'Tools cleaned and stored',
      'Products stored and stock room locked',
      'Equipment, AC and lights switched off',
      'Salon locked and alarm set',
    ],
  },
  {
    id: 'deepclean',
    kind: 'deepclean',
    name: 'Deep cleaning checklist',
    sort: 6,
    items: [
      'Chairs and stations moved, floor scrubbed underneath',
      'Wash basin drains de-clogged and descaled',
      'AC filters and vents cleaned',
      'Steamers, dryers and tools deep sanitised',
      'Product shelves emptied, wiped and expiry dates checked',
      'Washroom and pantry deep cleaned',
      'Glass, mirrors, lights and signage cleaned',
    ],
  },
] as const;

export const defaultSettings = [
  ['chain', 'cluster_admin'],
  ['closing_rule', 'submitted'],
  ['open_time', '09:30'],
  ['dc_every', '14'],
  ['dc_window', '2'],
] as const;
