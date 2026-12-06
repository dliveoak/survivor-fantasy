/* Site configuration.
 * Fill these in from Supabase → Project Settings → API to turn on commissioner accounts and
 * shareable cloud leagues. The anon (public) key is meant to be public: the database's
 * row-level security (supabase/schema.sql) is what protects each league.
 * Leave them empty and the site still works, saving the league in this browser only. */
window.SF_CONFIG = {
  supabaseUrl: 'https://ohmfiuxhermjsktkacsc.supabase.co',
  supabaseAnonKey: 'sb_publishable_uW40BYqv_Tqktoo0BieFwQ_RV0aUO-Y',
};
