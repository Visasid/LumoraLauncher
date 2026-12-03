use crate::db::Result;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Quality {
    Lite,
    #[default]
    Balanced,
    Advanced,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Style {
    Frosted,
    Clear,
    Liquid,
    #[default]
    Mixed,
    Custom,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Preferences {
    quality: Quality,
    style: Style,
    transparency: u8,
    clear: u8,
    frosted: u8,
    blur: u8,
    refraction: u8,
    edge: u8,
    reflection: u8,
    gloss: u8,
    thickness: u8,
    pointer: bool,
    tint: bool,
    contrast: bool,
    bright_dimming: bool,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            quality: Quality::Balanced,
            style: Style::Mixed,
            transparency: 55,
            clear: 74,
            frosted: 45,
            blur: 52,
            refraction: 47,
            edge: 57,
            reflection: 50,
            gloss: 45,
            thickness: 55,
            pointer: true,
            tint: true,
            contrast: true,
            bright_dimming: true,
        }
    }
}

impl Preferences {
    pub fn validate(&self) -> Result<()> {
        let levels = [
            self.transparency,
            self.clear,
            self.frosted,
            self.blur,
            self.refraction,
            self.edge,
            self.reflection,
            self.gloss,
            self.thickness,
        ];
        if levels.iter().any(|&level| level > 100) {
            return Err("Значения стеклянных материалов должны быть от 0 до 100 %.".into());
        }
        Ok(())
    }
}
