// Taxonomie Jojo Shopping : catégories principales et sous-catégories.
// Un produit enregistre l'identifiant de sa catégorie la plus précise (sous-catégorie) ;
// les anciens produits gardent l'identifiant principal (cat-hab, cat-alim, ...).
// `image` est une clé d'illustration embarquée dans l'application mobile (drawable jj_<clé>).

export interface JojoSubCategory { id: string; name: string; image?: string }
export interface JojoTopCategory { id: string; name: string; domain: string; image?: string; subs: JojoSubCategory[] }

const s = (id: string, name: string, image?: string): JojoSubCategory => ({ id, name, image });

export const JOJO_TAXONOMY: JojoTopCategory[] = [
  { id: 'cat-hab', name: 'Habillement', domain: 'Habillement', image: 'robes_femme', subs: [
    s('cat-hab-robes', 'Robes et tenues femme', 'robes_femme'),
    s('cat-hab-chemises', 'Chemises et vestes homme', 'chemises_homme'),
    s('cat-hab-costumes', 'Costumes', 'costumes'),
    s('cat-hab-enfants', 'Habits enfants', 'enfants_robes'),
    s('cat-hab-ceintures', 'Ceintures', 'ceintures'),
    s('cat-hab-chapeaux', 'Chapeaux et écharpes', 'chapeaux_echarpes'),
    s('cat-hab-autre', 'Autres vêtements'),
  ] },
  { id: 'cat-chaus', name: 'Chaussures', domain: 'Habillement', image: 'baskets', subs: [
    s('cat-chaus-femme', 'Chaussures femme', 'chaussures_femme'),
    s('cat-chaus-baskets', 'Baskets et sport', 'baskets'),
    s('cat-chaus-autre', 'Autres chaussures'),
  ] },
  { id: 'cat-sacs', name: 'Sacs et bagages', domain: 'Habillement', image: 'sacs_femme', subs: [
    s('cat-sacs-femme', 'Sacs à main', 'sacs_femme'),
    s('cat-sacs-dos', 'Sacs à dos', 'sacs_dos'),
    s('cat-sacs-sacoches', 'Sacoches et mallettes', 'sacoches'),
  ] },
  { id: 'cat-montres', name: 'Montres et bijoux', domain: 'Habillement', image: 'montres_bijoux_femme', subs: [
    s('cat-montres-femme', 'Montres et bijoux femme', 'montres_bijoux_femme'),
    s('cat-montres-homme', 'Montres homme', 'montres_homme'),
    s('cat-montres-lunettes', 'Lunettes', 'lunettes'),
  ] },
  { id: 'cat-cosm', name: 'Cosmétiques', domain: 'Beauté', image: 'kit_maquillage', subs: [
    s('cat-cosm-maquillage', 'Maquillage', 'maquillage'),
    s('cat-cosm-kits', 'Palettes et kits', 'kit_maquillage'),
    s('cat-cosm-parfums', 'Parfums', 'parfums'),
    s('cat-cosm-soins', 'Soins du visage et du corps'),
    s('cat-cosm-cheveux', 'Cheveux et perruques'),
    s('cat-cosm-ongles', 'Ongles et accessoires'),
  ] },
  { id: 'cat-pharma', name: 'Pharmacie et santé', domain: 'Pharmacie', subs: [
    s('cat-pharma-medicaments', 'Médicaments sans ordonnance'),
    s('cat-pharma-hygiene', 'Hygiène et protection'),
    s('cat-pharma-materiel', 'Matériel médical'),
    s('cat-pharma-complements', 'Vitamines et compléments'),
    s('cat-pharma-bebe', 'Bébé et maternité'),
    s('cat-pharma-premiers-soins', 'Premiers soins'),
  ] },
  { id: 'cat-elec', name: 'Électronique', domain: 'Électronique', image: 'smartphones', subs: [
    s('cat-elec-telephones', 'Téléphones', 'smartphones'),
    s('cat-elec-ordinateurs', 'Ordinateurs', 'ordinateurs'),
    s('cat-elec-ecouteurs', 'Écouteurs', 'ecouteurs_airpods'),
    s('cat-elec-casques', 'Casques et chargeurs', 'casques_accessoires'),
    s('cat-elec-stockage', 'Stockage', 'stockage'),
    s('cat-elec-autre', 'Autres appareils'),
  ] },
  { id: 'cat-enfants', name: 'Enfants et jouets', domain: 'Autre', image: 'jouets', subs: [
    s('cat-enfants-jouets', 'Jouets', 'jouets'),
    s('cat-enfants-ecole', 'Fournitures scolaires'),
  ] },
  { id: 'cat-maison', name: 'Maison et électroménager', domain: 'Autre', image: 'electromenager', subs: [
    s('cat-maison-electro', 'Électroménager', 'electromenager'),
    s('cat-maison-deco', 'Décoration et mobilier'),
    s('cat-maison-cuisine', 'Cuisine'),
  ] },
  { id: 'cat-sport', name: 'Sport et loisirs', domain: 'Autre', image: 'sport', subs: [
    s('cat-sport-equip', 'Équipements sportifs', 'sport'),
  ] },
  { id: 'cat-alim', name: 'Alimentaire', domain: 'Alimentation', image: 'panier_courses', subs: [
    s('cat-alim-riz', 'Riz', 'riz'),
    s('cat-alim-cereales', 'Céréales et grains', 'cereales'),
    s('cat-alim-farines', 'Farines', 'mais_farine'),
    s('cat-alim-tubercules', 'Manioc et tubercules', 'manioc'),
    s('cat-alim-legumineuses', 'Haricots et légumineuses', 'haricots_legumineuses'),
    s('cat-alim-huiles', 'Huiles et matières grasses', 'huiles_beurre'),
    s('cat-alim-volaille', 'Volaille', 'volaille'),
    s('cat-alim-viandes', 'Viandes', 'viande'),
    s('cat-alim-poissons', 'Poissons et fruits de mer', 'poisson'),
    s('cat-alim-oeufs', 'Oeufs', 'oeufs'),
    s('cat-alim-laitiers', 'Lait et produits laitiers', 'produits_laitiers'),
    s('cat-alim-legumes', 'Légumes', 'legumes'),
    s('cat-alim-feuilles', 'Légumes feuilles', 'feuilles'),
    s('cat-alim-fruits', 'Fruits', 'fruits'),
    s('cat-alim-pain', 'Pain et boulangerie', 'pain'),
    s('cat-alim-patisserie', 'Gâteaux et pâtisserie', 'gateaux'),
    s('cat-alim-pates', 'Pâtes', 'pates'),
    s('cat-alim-sucre', 'Sucre', 'sucre'),
    s('cat-alim-miel', 'Miel et confitures', 'miel_confitures'),
    s('cat-alim-cafe', 'Café et thé', 'cafe_the'),
    s('cat-alim-boissons', 'Boissons', 'boissons'),
    s('cat-alim-chocolat', 'Chocolat et biscuits', 'chocolat_biscuits'),
    s('cat-alim-chips', 'Chips et snacks', 'chips'),
    s('cat-alim-nouilles', 'Nouilles et plats préparés', 'snacks_nouilles'),
    s('cat-alim-sauces', 'Sauces et condiments', 'sauces'),
    s('cat-alim-conserves', 'Conserves', 'conserves'),
    s('cat-alim-epices', 'Épices', 'epices'),
    s('cat-alim-surgeles', 'Surgelés', 'surgeles'),
    s('cat-alim-glaces', 'Glaces', 'glaces'),
    s('cat-alim-autre', 'Autres produits alimentaires'),
  ] },
  { id: 'cat-auto', name: 'Auto Mobil', domain: 'Auto Mobil', image: 'berline', subs: [
    s('cat-auto-berlines', 'Berlines', 'berline'),
    s('cat-auto-suv', 'SUV et 4x4', 'suv'),
    s('cat-auto-pickups', 'Pick-up', 'pickup'),
    s('cat-auto-motos', 'Motos', 'moto'),
    s('cat-auto-scooters', 'Scooters', 'scooter'),
    s('cat-auto-camions', 'Camions', 'camion'),
    s('cat-auto-minibus', 'Minibus', 'minibus'),
    s('cat-auto-bus', 'Bus', 'bus'),
    s('cat-auto-bennes', 'Bennes', 'benne'),
    s('cat-auto-engins', 'Engins de chantier', 'engin'),
    s('cat-auto-freins', 'Freinage', 'freins'),
    s('cat-auto-moteurs', 'Moteurs', 'moteur'),
    s('cat-auto-batteries', 'Batteries', 'batteries'),
    s('cat-auto-huiles', 'Huiles et lubrifiants', 'huiles'),
    s('cat-auto-filtres', 'Filtres', 'filtres'),
    s('cat-auto-pneus', 'Pneus', 'pneus'),
    s('cat-auto-jantes', 'Jantes', 'jantes'),
    s('cat-auto-phares', 'Phares et feux', 'phares'),
    s('cat-auto-retros', 'Rétroviseurs', 'retroviseurs'),
    s('cat-auto-sieges', 'Sièges et intérieur', 'sieges'),
    s('cat-auto-autoradio', 'Autoradios', 'autoradio_android'),
    s('cat-auto-gps', 'GPS', 'gps_voiture'),
    s('cat-auto-dashcam', 'Caméras embarquées', 'dashcam'),
    s('cat-auto-cric', 'Crics', 'cric'),
    s('cat-auto-compresseur', 'Compresseurs', 'compresseur'),
    s('cat-auto-outils', 'Outils automobile', 'outils_coffret'),
    s('cat-auto-securite', 'Sécurité routière', 'triangle_extincteur'),
  ] },
  { id: 'cat-quin', name: 'Quincaillerie', domain: 'Quincaillerie', image: 'cles', subs: [
    s('cat-quin-outils', 'Outils à main', 'cles'),
    s('cat-quin-coffrets', 'Coffrets d\'outils', 'outils_coffret'),
    s('cat-quin-autre', 'Autre quincaillerie'),
  ] },
  { id: 'cat-livre', name: 'Livre', domain: 'Livre', subs: [] },
  { id: 'cat-autre', name: 'Autre', domain: 'Autre', subs: [] },
];

/** Identifiants de la catégorie et de toutes ses sous-catégories. */
export function jojoCategoryIds(id: string): string[] {
  const top = JOJO_TAXONOMY.find((c) => c.id === id);
  return top ? [top.id, ...top.subs.map((x) => x.id)] : [id];
}

/** Liste à plat pour les formulaires de publication : sous-catégories précises + catégories principales. */
export function jojoFlatCategories() {
  const out: { id: string; name: string; domain: string }[] = [];
  for (const c of JOJO_TAXONOMY) {
    if (c.subs.length === 0) out.push({ id: c.id, name: c.name, domain: c.domain });
    for (const x of c.subs) out.push({ id: x.id, name: `${c.name} › ${x.name}`, domain: c.domain });
  }
  return out;
}

export function jojoTopOf(categoryId: string | null | undefined): string | null {
  if (!categoryId) return null;
  const top = JOJO_TAXONOMY.find((c) => c.id === categoryId || c.subs.some((x) => x.id === categoryId));
  return top ? top.id : null;
}
