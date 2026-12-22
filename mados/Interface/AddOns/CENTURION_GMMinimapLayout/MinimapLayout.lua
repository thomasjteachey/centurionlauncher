local BUTTON_GAP = 3
local SEARCH_STEP = 5

local gmButton, battlegroundButton, setPoint
local preferredX, preferredY

local function GetBounds(frame, mapX, mapY, mapScale)
	local x, y = frame:GetCenter()
	if not x or not y then return end
	local scale = frame:GetEffectiveScale() / mapScale
	return {
		x = x * scale - mapX,
		y = y * scale - mapY,
		halfWidth = frame:GetWidth() * scale / 2,
		halfHeight = frame:GetHeight() * scale / 2,
	}
end

local function Overlaps(x, y, halfWidth, halfHeight, bounds)
	return math.abs(x - bounds.x) < halfWidth + bounds.halfWidth + BUTTON_GAP
		and math.abs(y - bounds.y) < halfHeight + bounds.halfHeight + BUTTON_GAP
end

local function FindClearPosition(x, y)
	local mapX, mapY = Minimap:GetCenter()
	if not mapX or not mapY then return x, y end
	local mapScale = Minimap:GetEffectiveScale()
	-- Reserve the queue button's footprint even while no queue is active.
	local queue = GetBounds(battlegroundButton, mapX, mapY, mapScale)
	if not queue then return x, y end
	local gmScale = gmButton:GetEffectiveScale() / mapScale
	local halfWidth = gmButton:GetWidth() * gmScale / 2
	local halfHeight = gmButton:GetHeight() * gmScale / 2
	if not Overlaps(x, y, halfWidth, halfHeight, queue) then return x, y end

	local radius = math.sqrt(x * x + y * y)
	if radius == 0 then return x, y end
	local nearby = {}
	for _, child in ipairs({Minimap:GetChildren()}) do
		if child ~= gmButton and child ~= battlegroundButton and child:IsObjectType("Button") and child:IsVisible() then
			local bounds = GetBounds(child, mapX, mapY, mapScale)
			if bounds then nearby[#nearby + 1] = bounds end
		end
	end

	local angle = math.atan2(y, x)
	local fallbackX, fallbackY
	for offset = SEARCH_STEP, 180, SEARCH_STEP do
		for direction = -1, 1, 2 do
			local candidate = angle + math.rad(offset * direction)
			local nextX, nextY = radius * math.cos(candidate), radius * math.sin(candidate)
			if not Overlaps(nextX, nextY, halfWidth, halfHeight, queue) then
				fallbackX, fallbackY = fallbackX or nextX, fallbackY or nextY
				local occupied = false
				for _, bounds in ipairs(nearby) do
					if Overlaps(nextX, nextY, halfWidth, halfHeight, bounds) then
						occupied = true
						break
					end
				end
				if not occupied then return nextX, nextY end
			end
		end
	end
	return fallbackX or x, fallbackY or y
end

local function PositionGMButton()
	if not preferredX then return end
	local x, y = FindClearPosition(preferredX, preferredY)
	local _, _, _, currentX, currentY = gmButton:GetPoint()
	if currentX and currentY and math.abs(currentX - x) < 0.01 and math.abs(currentY - y) < 0.01 then return end
	gmButton:ClearAllPoints()
	setPoint(gmButton, "CENTER", Minimap, "CENTER", x, y)
end

local function RememberGMAnchor(point, relativeTo, relativePoint, x, y)
	if point == "CENTER" and relativeTo == Minimap and relativePoint == "CENTER" then
		preferredX, preferredY = x or 0, y or 0
	else
		preferredX, preferredY = nil, nil
	end
end

local loader = CreateFrame("Frame")
loader:RegisterEvent("PLAYER_LOGIN")
loader:RegisterEvent("PLAYER_ENTERING_WORLD")
loader:SetScript("OnEvent", function(self)
	if not gmButton then
		local gm, queue = CENTURION_GMOnlineMinimapButton, MiniMapBattlefieldFrame
		if not gm or not queue then return end
		gmButton, battlegroundButton = gm, queue
		-- Keep the unhooked method so a correction does not replace the drag position.
		setPoint = gm.SetPoint
		hooksecurefunc(gm, "SetPoint", function(_, ...)
			RememberGMAnchor(...)
			PositionGMButton()
		end)
		queue:HookScript("OnShow", PositionGMButton)
		RememberGMAnchor(gm:GetPoint())
		-- The embedded GM Panel can place its button before the saved settings load.
		local settings = CENTURION_GMOnlineDB
		if preferredX and type(settings) == "table" and type(settings.minimapAngle) == "number" then
			local radius = math.sqrt(preferredX * preferredX + preferredY * preferredY)
			local angle = math.rad(settings.minimapAngle)
			preferredX, preferredY = radius * math.cos(angle), radius * math.sin(angle)
		end
		self:UnregisterEvent("PLAYER_LOGIN")
	end
	PositionGMButton()
end)
