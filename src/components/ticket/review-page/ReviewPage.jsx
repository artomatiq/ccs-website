import { useState, useEffect } from "react"
import { useAuth } from "../../../auth/AuthContext"
import { apiFetch } from "../../../api/apiFetch"
import "./reviewPage.css"
import TicketOverlay from "../ticket-overlay/TicketOverlay"
import { useTransitionNavigate } from "../../../contexts/TransitionContext"
import Swal from "sweetalert2"

const FLEET = ["VV01", "VV02"]
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
const uncapWords = (s) => s.split(/\s+/).filter((w) => /^[a-z]/.test(w))
const DELETE_REASONS = {
    "bad-photo": "Bad photo",
    duplicate: "Duplicate",
    test: "Test upload",
    other: "Other",
}
const SWAL_CLASSES = {
    container: "swal-container",
    popup: "swal-popup",
    title: "swal-title",
    content: "swal-content",
    confirmButton: "swal-confirm-button",
}
// Shifts longer than this get a "are you sure?" prompt before confirming (not a hard block).
const LONG_SHIFT_HOURS = 8
const toMinutes = (hhmm) => {
    const [h, m] = hhmm.split(":").map(Number)
    return h * 60 + m
}
// 960 -> "16 hours", 570 -> "9 hours 30 minutes"
const formatDuration = (totalMin) => {
    const h = Math.floor(totalMin / 60)
    const m = totalMin % 60
    const parts = []
    if (h) parts.push(`${h} hour${h !== 1 ? "s" : ""}`)
    if (m) parts.push(`${m} minute${m !== 1 ? "s" : ""}`)
    return parts.join(" ")
}
// apiFetch throws Error(responseText) on non-2xx; pull the JSON error back out.
const parseApiError = (err) => {
    try {
        return JSON.parse(err.message)
    } catch {
        return { error: err.message }
    }
}

export default function ReviewPage(props) {
    const { isAdmin, user, logout } = useAuth()

    const [imgLoaded, setImgLoaded] = useState(false)
    const [imgError, setImgError] = useState(false)
    const [isSubmitting, setIsSubmitting] = useState(false)
    const [isConfirmed, setIsConfirmed] = useState(false)
    const [isDeleting, setIsDeleting] = useState(false)
    const [reviewForm, setReviewForm] = useState({})
    const [touched, setTouched] = useState({
        date: false,
        day: false,
        customerName: false,
        jobName: false,
        // city: false,
        truckNo: false,
        start: false,
        stop: false,
    })
    const { dbTicket, setDbTicket } = props
    const navigate = useTransitionNavigate()

    const handleConfirm = async () => {
        if (isSubmitting) return
        setIsSubmitting(true)
        const cleanedForm = Object.fromEntries(
            Object.entries(reviewForm).map(([key, obj]) => [
                key,
                obj?.value ?? null,
            ]),
        )
        const errors = []

        // REQUIRED FIELDS
        const REQUIRED_FIELDS = ["ticketNumber", "date", "day", "customerName", "jobName", "start", "stop", "truckNo"]
        const missing = REQUIRED_FIELDS.filter((k) => typeof cleanedForm[k] !== "string" || !cleanedForm[k].trim())
        if (missing.length) {
            errors.push(`Missing required fields: ${missing.join(", ")}`)
        }

        // DATE VALIDATION
        if (cleanedForm.date) {
            const [yyyy, mm, dd] = cleanedForm.date.split("-").map(Number)
            const dateObj = new Date(Date.UTC(yyyy, mm - 1, dd))
            const isRealDate =
                dateObj.getUTCFullYear() === yyyy &&
                dateObj.getUTCMonth() === mm - 1 &&
                dateObj.getUTCDate() === dd

            if (!isRealDate) {
                errors.push("Date is not a valid calendar date.")
                cleanedForm.date = null
            } else {
                const now = new Date()
                const todayUTC = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
                const ticketUTC = dateObj.getTime()
                const dayMs = 24 * 60 * 60 * 1000
                if (ticketUTC > todayUTC) {
                    errors.push("Date cannot be in the future.")
                    cleanedForm.date = null
                } else if (ticketUTC < todayUTC - 7 * dayMs) {
                    errors.push("Ticket must be dated within the past week.")
                    cleanedForm.date = null
                } else if (cleanedForm.day) {
                    const expectedDay = DAY_NAMES[dateObj.getUTCDay()]
                    if (cleanedForm.day.toLowerCase() !== expectedDay.toLowerCase()) {
                        errors.push(`'${cleanedForm.day}' doesn't match date (expected ${expectedDay}).`)
                        cleanedForm.day = null
                    }
                }
            }
        }

        // TRUCK VALIDATION
        if (cleanedForm.truckNo && !FLEET.includes(cleanedForm.truckNo)) {
            errors.push(`'${cleanedForm.truckNo}' is not a valid truck number.`)
            cleanedForm.truckNo = null
        }

        // CAPITALIZATION
        for (const [key, label] of [["customerName", "Customer name"], ["jobName", "Job name"]]) {
            if (cleanedForm[key]) {
                const bad = uncapWords(cleanedForm[key])
                if (bad.length) {
                    errors.push(`${label} has uncapitalized words: ${bad.join(", ")}.`)
                    cleanedForm[key] = null
                }
            }
        }

        // TIME VALIDATION
        if (cleanedForm.start && cleanedForm.stop) {
            if (cleanedForm.start >= cleanedForm.stop) {
                errors.push("Start time must be earlier than stop time.")
                cleanedForm.start = null
                cleanedForm.stop = null
            }
        }
        // HANDLE ERRORS
        if (errors.length > 0) {
            Swal.fire({
                html: errors.join("<br>"),
                icon: "warning",
                customClass: {
                    container: "swal-container",
                    popup: "swal-popup",
                    title: "swal-title",
                    content: "swal-content",
                    confirmButton: "swal-confirm-button",
                },
            })
            setReviewForm((prev) => {
                const updated = { ...prev }
                Object.keys(cleanedForm).forEach((key) => {
                    if (cleanedForm[key] === null && prev[key]) {
                        updated[key] = {
                            ...prev[key],
                            value: null,
                        }
                    }
                })
                return updated
            })
            setTouched((prev) => {
                const updated = { ...prev }
                Object.keys(cleanedForm).forEach((key) => {
                    if (cleanedForm[key] === null) {
                        updated[key] = false
                    }
                })
                return updated
            })
            setIsSubmitting(false)
            return
        }
        // LONG SHIFT WARNING (soft: the driver can still confirm)
        const shiftMin = toMinutes(cleanedForm.stop) - toMinutes(cleanedForm.start)
        if (shiftMin > LONG_SHIFT_HOURS * 60) {
            const { isConfirmed: sure } = await Swal.fire({
                title: `This shift is ${formatDuration(shiftMin)}.`,
                text: "Are you sure? Please double-check the start and stop times.",
                icon: "warning",
                showCancelButton: true,
                confirmButtonText: "Yes, confirm",
                cancelButtonText: "Go back",
                focusCancel: true,
                width: "24em",
                customClass: SWAL_CLASSES,
            })
            if (!sure) {
                setIsSubmitting(false)
                return
            }
        }
        // API CALL
        const confirmUrl =
            process.env.REACT_APP_API_BASE_URL +
            `/tickets/${dbTicket.id}/confirm`
        let res
        try {
            res = await apiFetch(confirmUrl, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(cleanedForm),
            }, logout)
        } catch (err) {
            Swal.fire({
                text: "Failed to confirm ticket. Contact admin.",
                icon: "warning",
                customClass: {
                    container: "swal-container",
                    popup: "swal-popup",
                    title: "swal-title",
                    content: "swal-content",
                    confirmButton: "swal-confirm-button",
                },
            })
            setIsSubmitting(false)
            return
        }
        const data = await res.json()
        setIsSubmitting(false)
        setIsConfirmed(true)
        const result = await Swal.fire({
            text: data.message || "Ticket successfully processed.",
            icon: "success",
            confirmButtonText: "OK",
            width: "22em",
            customClass: {
                container: "swal-container",
                popup: "swal-popup",
                title: "swal-title",
                content: "swal-content",
                confirmButton: "swal-confirm-button",
            },
        })
        if (result.isConfirmed) {
            if (!isAdmin) {
                logout()
            }
            navigate(`/ticket/${user}/dash`)
        }
    }
    // Load the next unconfirmed ticket into the review page, or return to the dashboard if none.
    const goToNextExtracted = async (excludeId) => {
        try {
            const url = process.env.REACT_APP_API_BASE_URL
            const listRes = await apiFetch(`${url}/tickets?status=extracted`, {}, logout)
            const { tickets = [] } = await listRes.json()
            // The status index is eventually consistent, so the ticket just deleted may still be listed.
            const next = tickets.find((t) => t.ticketId !== excludeId)
            if (next) {
                const res = await apiFetch(`${url}/tickets/${next.ticketId}`, {}, logout)
                const data = await res.json()
                if (data.status === "extracted") {
                    setDbTicket({
                        id: data.ticketId,
                        status: data.status,
                        text: data.extraction?.data,
                        corners: data.extraction?.apex,
                        downloadUrl: data.imageUrl,
                    })
                    return
                }
            }
        } catch (err) {
            console.error(err)
        }
        navigate("/ticket/admin/dash")
    }

    const handleDelete = async () => {
        if (isDeleting || isSubmitting || isConfirmed) return
        const ticketLabel = dbTicket?.text?.ticketNumber ? `ticket #${dbTicket.text.ticketNumber}` : "this ticket"
        const ticketId = dbTicket.id
        const url = process.env.REACT_APP_API_BASE_URL

        const result = await Swal.fire({
            title: `Delete ${ticketLabel}?`,
            text: "It will be removed from the unconfirmed queue.",
            icon: "warning",
            input: "select",
            inputOptions: DELETE_REASONS,
            inputPlaceholder: "Select a reason",
            inputValidator: (value) => (value ? undefined : "Please select a reason."),
            showCancelButton: true,
            confirmButtonText: "Delete",
            cancelButtonText: "Cancel",
            focusCancel: true,
            showLoaderOnConfirm: true,
            allowOutsideClick: () => !Swal.isLoading(),
            width: "24em",
            customClass: {
                ...SWAL_CLASSES,
                confirmButton: "swal-delete-button",
            },
            preConfirm: async (reason) => {
                setIsDeleting(true)
                try {
                    await apiFetch(`${url}/tickets/${ticketId}`, {
                        method: "DELETE",
                        body: JSON.stringify({ reason }),
                    }, logout)
                    return { deleted: true }
                } catch (err) {
                    const body = parseApiError(err)
                    // 409: someone confirmed it in the meantime. Nothing to retry.
                    if (body.status) return { deleted: false, conflict: body.status }
                    setIsDeleting(false)
                    Swal.showValidationMessage("Failed to delete ticket. Please try again.")
                    return false
                }
            },
        })

        if (!result.isConfirmed) {
            setIsDeleting(false)
            return
        }

        if (result.value?.conflict) {
            await Swal.fire({
                text: `This ticket is already ${result.value.conflict} and can no longer be deleted.`,
                icon: "info",
                width: "22em",
                customClass: SWAL_CLASSES,
            })
            navigate("/ticket/admin/dash")
            return
        }

        await Swal.fire({
            text: `${ticketLabel.charAt(0).toUpperCase()}${ticketLabel.slice(1)} deleted.`,
            icon: "success",
            timer: 1200,
            showConfirmButton: false,
            width: "22em",
            customClass: SWAL_CLASSES,
        })
        await goToNextExtracted(ticketId)
    }
    // Reset loading state when new image arrives
    useEffect(() => {
        if (dbTicket?.downloadUrl) {
            setImgLoaded(false)
            setImgError(false)
        }
    }, [dbTicket?.downloadUrl])
    // Scroll
    useEffect(() => {
        const id = requestAnimationFrame(() => {
            const review = document.querySelector(".review-wrapper")
            const header = document.querySelector(".header-container")
            if (!review || !header) return
            const reviewTop =
                review.getBoundingClientRect().top + window.scrollY
            const headerHeight = header.offsetHeight
            window.scrollTo({ top: reviewTop - headerHeight })
        })
        return () => cancelAnimationFrame(id)
    }, [])
    //GUARDS
    if (!dbTicket?.downloadUrl) {
        return <div>Fetching ticket...</div>
    }
    if (imgError) {
        return <div>Failed to load image.</div>
    }
    return (
        <>
        <button id="back-button" onClick={() => navigate("/ticket/admin/dash")}>
            <i className="bx bx-arrow-back" />
            Dashboard
        </button>
        <div className="review-wrapper">
            {!imgLoaded && <div>Loading image...</div>}

            <div className="ticket-wrapper">
                <div className="ticket-number">
                    Ticket {dbTicket?.text?.ticketNumber}
                </div>

                <div className="ticket-box">
                    <img
                        src={dbTicket.downloadUrl}
                        alt="ValidTicketImg"
                        className="ticket-image"
                        onLoad={() => setImgLoaded(true)}
                        onError={() => setImgError(true)}
                    />

                    <TicketOverlay
                        dbTicket={dbTicket}
                        reviewForm={reviewForm}
                        setReviewForm={setReviewForm}
                        touched={touched}
                        setTouched={setTouched}
                    />
                </div>
            </div>

            <div className="review-actions">
                <button
                    type="button"
                    onClick={handleConfirm}
                    className={`button${isSubmitting ? " is-loading" : ""}`}
                    id="confirm-button"
                    disabled={!Object.values(touched).every(Boolean) || isSubmitting || isConfirmed || isDeleting}
                >
                    <span className="scan scan-fwd" aria-hidden="true"></span>
                    <span className="confirm-inner">
                        {isSubmitting ? (
                            <>
                                Confirming
                                <span className="dots-anim"></span>
                            </>
                        ) : (
                            "Confirm"
                        )}
                    </span>
                </button>

                {isAdmin && (
                    <button
                        type="button"
                        id="delete-button"
                        onClick={handleDelete}
                        disabled={isDeleting || isSubmitting || isConfirmed}
                    >
                        <i className="bx bx-trash" aria-hidden="true" />
                        Delete ticket
                    </button>
                )}
            </div>
        </div>
        </>
    )
}
