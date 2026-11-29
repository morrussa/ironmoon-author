-- Synthetic IDs for the reference host. No private game module is loaded.
local M = {}
function M.load()
    return {
        actors={"hero"}, companions={}, items={}, equipment={}, item_prices={},
        encounters={}, grant={"demo_cache"}, steal={}, recipes={},
        pictures={}, sounds={}, actions={}, expressions={}, maps={},
        followers={}, actor_sprites={}, action_sprites={}, expression_speakers={},
        picture_assets={}, sound_assets={}, sources={},
        labels={actors={hero="Example traveler"}, grant={demo_cache="Example reward"}},
    }
end
return M
