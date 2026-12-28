//! The few words Bastion's Rust side shows itself (the tray menu, Windows
//! notifications). Everything in the windows is translated by ui/i18n.js.
//! The language comes from the UI, which knows the player's choice.

/// English → (Spanish, German, French). "{0}" is a number filled in later.
const WORDS: &[(&str, &str, &str, &str)] = &[
    ("Open Bastion", "Abrir Bastion", "Bastion öffnen", "Ouvrir Bastion"),
    ("Show / hide overlay", "Mostrar / ocultar el overlay", "Overlay zeigen / verbergen", "Afficher / masquer l'overlay"),
    ("Show / hide ring dock", "Mostrar / ocultar la barra de anillos", "Ringleiste zeigen / verbergen", "Afficher / masquer la barre d'anneaux"),
    ("Show / hide touch screen", "Mostrar / ocultar la pantalla táctil", "Touchscreen zeigen / verbergen", "Afficher / masquer l'écran tactile"),
    ("Quit", "Salir", "Beenden", "Quitter"),
    ("Bastion: AFK warning", "Bastion: aviso AFK", "Bastion: AFK-Warnung", "Bastion : alerte AFK"),
    ("AFK warning", "Aviso AFK", "AFK-Warnung", "Alerte AFK"),
    ("Last warning: still AFK?", "Último aviso: ¿sigues AFK?", "Letzte Warnung: noch AFK?", "Dernière alerte : toujours AFK ?"),
    ("No input for {0} minutes. The game may kick you soon.", "Sin actividad durante {0} minutos. El juego podría expulsarte pronto.", "Seit {0} Minuten keine Eingabe. Das Spiel könnte dich bald rauswerfen.", "Aucune action depuis {0} minutes. Le jeu risque de vous expulser bientôt."),
    ("No input for {0} minutes. The AFK kick may be coming.", "Sin actividad durante {0} minutos. Puede que llegue la expulsión por AFK.", "Seit {0} Minuten keine Eingabe. Der AFK-Kick könnte kommen.", "Aucune action depuis {0} minutes. L'expulsion AFK pourrait arriver."),
];

/// `key` in `lang` ("en", "es", "de", "fr"), with `{0}` replaced by `n`.
pub fn tr(lang: &str, key: &str, n: Option<u64>) -> String {
    let row = WORDS.iter().find(|w| w.0 == key);
    let s = match (row, lang) {
        (Some(w), "es") => w.1,
        (Some(w), "de") => w.2,
        (Some(w), "fr") => w.3,
        _ => key,
    };
    match n {
        Some(n) => s.replace("{0}", &n.to_string()),
        None => s.to_string(),
    }
}

/// Keep only languages Bastion has.
pub fn clean(lang: &str) -> &'static str {
    match lang {
        "es" => "es",
        "de" => "de",
        "fr" => "fr",
        _ => "en",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn words() {
        assert_eq!(tr("de", "Quit", None), "Beenden");
        assert_eq!(tr("en", "Quit", None), "Quit");
        assert_eq!(tr("xx", "Quit", None), "Quit");
        assert_eq!(tr("es", "No input for {0} minutes. The game may kick you soon.", Some(12)), "Sin actividad durante 12 minutos. El juego podría expulsarte pronto.");
        assert_eq!(clean("fr"), "fr");
        assert_eq!(clean("pt"), "en");
    }
}
