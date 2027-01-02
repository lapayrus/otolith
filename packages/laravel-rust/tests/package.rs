use std::path::{Path, PathBuf};

use futures_util::future::BoxFuture;
use laravel::container::Inject;
use laravel::foundation::ApplicationBuilder;
use laravel::testing::prelude::*;
use otolith_laravel::{
    Driver, Options, Otolith, OtolithServiceProvider, RegistersOtolithDrivers, Transcript,
};

fn sample() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/audio/sample.wav")
}

fn fleurs_clip() -> PathBuf {
    let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/fleurs");
    let list = std::fs::read_to_string(fixtures.join("en.tsv")).unwrap();
    fixtures.join("en").join(list.split('\t').next().unwrap())
}

/// A stand-in for any model Otolith does not ship.
struct Echo;

impl Driver for Echo {
    fn transcribe<'a>(
        &'a self,
        path: &'a Path,
        options: &'a Options,
    ) -> BoxFuture<'a, laravel::Result<Transcript>> {
        Box::pin(async move {
            let name = path.file_name().unwrap().to_string_lossy();
            let language = options.language.as_deref().unwrap_or("none");
            Ok(Transcript::from_text(format!("{name} {language}")))
        })
    }
}

fn configure() -> ApplicationBuilder {
    Application::configure()
        .for_testing(env!("CARGO_MANIFEST_DIR"))
        .with_providers(|providers| {
            providers.add(OtolithServiceProvider);
        })
        .with_services(|app| {
            app.otolith_drivers().extend("echo", Echo);
        })
        .with_routing(|routing, _| {
            routing.web(|route| {
                route.get("/transcribe", async |otolith: Inject<Otolith>| {
                    let transcript = otolith.file(sample()).language("hi").transcribe().await?;
                    laravel::Result::<String>::Ok(transcript.text().to_owned())
                });
                route.get("/unreadable", async |otolith: Inject<Otolith>| {
                    let transcript = otolith.file("Cargo.toml").transcribe().await?;
                    laravel::Result::<String>::Ok(transcript.text().to_owned())
                });
                route.get("/fleurs", async |otolith: Inject<Otolith>| {
                    let transcript = otolith.file(fleurs_clip()).transcribe().await?;
                    assert!(!transcript.words().is_empty());
                    laravel::Result::<String>::Ok(transcript.text().to_lowercase())
                });
            });
        })
}

#[laravel::test]
async fn a_custom_driver_is_selected_by_the_environment() {
    configure()
        .with_envs([("OTOLITH_DRIVER", "echo")])
        .create()
        .get("/transcribe")
        .await
        .assert_ok()
        .assert_see("sample.wav hi");
}

#[laravel::test]
async fn an_unknown_driver_stops_the_application_from_booting() {
    let error = configure()
        .with_envs([("OTOLITH_DRIVER", "typo")])
        .create()
        .boot()
        .await
        .expect_err("booting should fail")
        .to_string();
    assert!(error.contains("`typo` is not registered"), "{error}");
}

#[laravel::test]
async fn files_over_the_size_limit_never_reach_a_driver() {
    configure()
        .with_envs([("OTOLITH_DRIVER", "echo"), ("OTOLITH_MAX_FILE_BYTES", "10")])
        .create()
        .get("/transcribe")
        .await
        .assert_status(413);
}

#[laravel::test]
async fn unreadable_audio_is_refused_without_naming_the_server_path() {
    let response = configure()
        .create()
        .get("/unreadable")
        .header("accept", "application/json")
        .await;
    response
        .assert_status(422)
        .assert_see("could not be read")
        .assert_dont_see("Cargo.toml")
        .assert_dont_see(env!("CARGO_MANIFEST_DIR"));
}

#[cfg(feature = "ai")]
fn create_with_ai() -> Application {
    configure()
        .with_envs([("OTOLITH_DRIVER", "ai:openai")])
        .create()
}

#[cfg(feature = "ai")]
#[laravel::test(app = create_with_ai)]
async fn an_ai_driver_uses_the_ai_sdk_provider(app: Application) {
    let fake = laravel::ai::fake_transcriptions().reply("From the cloud.");

    app.get("/transcribe")
        .await
        .assert_ok()
        .assert_see("From the cloud.");

    fake.assert_generated(|request| {
        request.provider == "openai" && request.language.as_deref() == Some("hi")
    });
}

#[cfg(not(feature = "ai"))]
#[laravel::test]
async fn an_ai_driver_without_the_feature_explains_the_fix() {
    let error = configure()
        .with_envs([("OTOLITH_DRIVER", "ai:openai")])
        .create()
        .boot()
        .await
        .expect_err("booting should fail")
        .to_string();
    assert!(error.contains("`ai` feature"), "{error}");
}

// Run: OTOLITH_MODEL_DIR=/path/to/models cargo test --release -- --ignored
#[laravel::test]
#[ignore = "needs downloaded models"]
async fn the_local_driver_transcribes_real_audio() {
    let dir = std::env::var("OTOLITH_MODEL_DIR").expect("OTOLITH_MODEL_DIR");
    configure()
        .with_envs([("OTOLITH_MODEL_DIR", dir)])
        .create()
        .get("/fleurs")
        .await
        .assert_ok()
        .assert_see("beer");
}
