#[derive(Debug, PartialEq, Clone, Copy)]
pub enum Mode {
    Passive,
    Interactive,
    Hidden,
}
impl Mode {
    pub fn next(self, interaction: bool) -> Self {
        if !interaction && self != Self::Hidden {
            Self::Hidden
        } else if interaction && self != Self::Interactive {
            Self::Interactive
        } else {
            Self::Passive
        }
    }
}
#[test]
fn interaction_round_trip() {
    use Mode::*;
    assert_eq!(Passive.next(true), Interactive);
    assert_eq!(Interactive.next(true), Passive);
}
#[test]
fn hiding_disarms_input() {
    use Mode::*;
    assert_eq!(Interactive.next(false), Hidden);
    assert_eq!(Passive.next(false), Hidden);
    assert_eq!(Hidden.next(false), Passive);
    assert_eq!(Hidden.next(true), Interactive);
}
