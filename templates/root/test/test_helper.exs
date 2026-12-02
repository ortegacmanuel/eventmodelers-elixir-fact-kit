# By default only the tests that pin down the board run: every slice's board
# scenarios (`scenarios.ex`, run by `test/my_app/model_test.exs`) and the
# architecture rules (`test/my_app/rules_test.exs`, `Datumo.Rules`).
# Everything else — adapters, processors, utilities — carries
# `@moduletag :extra` and runs by hand with `mix test --include extra`.
# Screens, controllers and plugs get no tests.
ExUnit.start(exclude: [:extra])
