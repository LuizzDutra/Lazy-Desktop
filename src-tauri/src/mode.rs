#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Action {
    Toggle,
    InteractButton,
    Visibility,
    Edit,
    Release,
    Recover,
    Present,
}
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Mode {
    Passive,
    Interactive,
    Hidden,
    Editing,
}
impl Mode {
    pub fn active(self) -> bool {
        matches!(self, Self::Interactive | Self::Editing)
    }
    pub fn windowed_next(self, action: Action) -> Self {
        match action {
            Action::InteractButton => self,
            Action::Edit => self.next(action),
            Action::Toggle => Self::Interactive,
            _ if self == Self::Editing => Self::Editing,
            _ => Self::Interactive,
        }
    }
    pub fn next(self, action: Action) -> Self {
        use Action::*;
        match action {
            InteractButton if self == Self::Passive => Self::Interactive,
            InteractButton => self,
            Release if self == Self::Hidden => Self::Hidden,
            Toggle if !self.active() => Self::Interactive,
            Visibility if self != Self::Hidden => Self::Hidden,
            Edit if self == Self::Editing => Self::Interactive,
            Edit => Self::Editing,
            _ => Self::Passive,
        }
    }
}
#[test]
fn windowed_start_and_recovery_keep_input_available() {
    use Action::*;
    use Mode::*;
    assert_eq!(Hidden.windowed_next(Present), Interactive);
    assert_eq!(Interactive.windowed_next(Edit), Editing);
    assert_eq!(Editing.windowed_next(Edit), Interactive);
    for action in [Recover, Present, Visibility, Release] {
        assert_eq!(Editing.windowed_next(action), Editing);
        assert_eq!(Interactive.windowed_next(action), Interactive);
    }
    assert_eq!(Editing.windowed_next(Toggle), Interactive);
}
#[test]
fn passive_button_cannot_toggle_back_or_reopen_a_hidden_workspace() {
    use Mode::*;
    assert_eq!(Passive.next(Action::InteractButton), Interactive);
    for mode in [Interactive, Editing, Hidden] {
        assert_eq!(mode.next(Action::InteractButton), mode);
    }
}
#[test]
fn interaction_round_trip() {
    use Mode::*;
    assert_eq!(Passive.next(Action::Toggle), Interactive);
    assert_eq!(Interactive.next(Action::Toggle), Passive);
}
#[test]
fn hiding_disarms_input() {
    use Mode::*;
    assert_eq!(Interactive.next(Action::Visibility), Hidden);
    assert_eq!(Passive.next(Action::Visibility), Hidden);
    assert_eq!(Hidden.next(Action::Visibility), Passive);
    assert_eq!(Hidden.next(Action::Release), Hidden);
    assert_eq!(Hidden.next(Action::Toggle), Interactive);
}
#[test]
fn edit_and_recovery() {
    use Action::*;
    use Mode::*;
    assert_eq!(Interactive.next(Edit), Editing);
    assert_eq!(Editing.next(Edit), Interactive);
    assert_eq!(Editing.next(Toggle), Passive);
    assert_eq!(Hidden.next(Recover), Passive);
    assert_eq!(Hidden.next(Present), Passive);
    assert_eq!(Editing.next(Present), Passive);
    assert_eq!(Editing.next(Visibility), Hidden);
}
